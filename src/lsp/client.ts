// Minimal LSP client over stdio: Content-Length framing, request/response
// correlation, server->client requests, timeouts, crash detection.

import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import type { RefactorConfig } from '../config.js';
import { logDebug } from '../config.js';

export interface LspErrorShape {
  code?: number;
  message?: string;
  data?: unknown;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

export type ServerRequestHandler = (
  method: string,
  params: unknown,
) => Promise<unknown> | unknown;

export type ServerNotificationHandler = (method: string, params: unknown) => void;

export class LspConnection {
  private proc: ChildProcess;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private disposed = false;
  private exitError: Error | undefined;

  constructor(
    private readonly config: RefactorConfig,
    command: string,
    args: string[],
    private readonly label: string,
    private readonly onServerRequest: ServerRequestHandler,
    private readonly onServerNotification: ServerNotificationHandler,
  ) {
    this.proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout?.on('data', (chunk: Buffer) => this.onData(chunk));
    this.proc.stderr?.on('data', (chunk: Buffer) => {
      logDebug(config, `[${label}] ${chunk.toString().trimEnd()}`);
    });
    this.proc.on('error', (err) => this.failAll(new Error(`language server "${label}" failed to start: ${err.message}`)));
    this.proc.on('exit', (code, signal) => {
      if (!this.disposed) {
        this.failAll(new Error(`language server "${label}" exited unexpectedly (code=${code ?? 'null'} signal=${signal ?? 'null'})`));
      }
    });
  }

  get alive(): boolean {
    return !this.disposed && !this.exitError && this.proc.exitCode === null && !this.proc.killed;
  }

  private failAll(error: Error): void {
    if (this.exitError) return;
    this.exitError = error;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.failAll(new Error(`language server "${this.label}" sent a frame without Content-Length`));
        return;
      }
      const len = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + len) return;
      const body = this.buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
      this.buffer = this.buffer.subarray(bodyStart + len);
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(body) as Record<string, unknown>;
      } catch {
        continue;
      }
      void this.handleMessage(msg);
    }
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    const id = msg.id as number | undefined;
    const method = msg.method as string | undefined;
    if (method && id !== undefined && id !== null) {
      // server -> client request
      try {
        const result = await this.onServerRequest(method, msg.params);
        this.write({ jsonrpc: '2.0', id, result: result ?? null });
      } catch (err) {
        this.write({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        });
      }
      return;
    }
    if (method && id === undefined) {
      try {
        this.onServerNotification(method, msg.params);
      } catch {
        // notification handlers must never break framing
      }
      return;
    }
    if (id !== undefined && id !== null) {
      const pending = this.pending.get(Number(id));
      if (!pending) return;
      this.pending.delete(Number(id));
      clearTimeout(pending.timer);
      const error = msg.error as LspErrorShape | undefined;
      if (error) {
        const err = new Error(
          `${pending.method} failed (${error.code ?? '?'}): ${error.message ?? 'unknown LSP error'}`,
        );
        (err as Error & { lspCode?: number }).lspCode = error.code;
        pending.reject(err);
      } else {
        pending.resolve(msg.result ?? null);
      }
    }
  }

  private write(payload: Record<string, unknown>): void {
    if (!this.proc.stdin?.writable) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    this.proc.stdin.write(Buffer.concat([header, body]));
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.exitError) return Promise.reject(this.exitError);
    if (!this.alive) return Promise.reject(new Error(`language server "${this.label}" is not running`));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${this.config.requestTimeoutMs} ms (server: ${this.label})`));
      }, this.config.requestTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      if (this.alive) {
        await Promise.race([
          this.request('shutdown', null).catch(() => undefined),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
        try { this.notify('exit', null); } catch { /* ignore */ }
      }
    } finally {
      try { this.proc.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { this.proc.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.();
    }
  }
}

export function resolveOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (name.includes('/')) return name;
  const pathEnv = env.PATH ?? '';
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue;
    const candidate = `${dir.replace(/\/$/, '')}/${name}`;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}
