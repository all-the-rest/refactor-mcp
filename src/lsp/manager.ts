// Language-server pool: one server process per (language server, project
// root), document synchronisation, and server->client request handling.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { RefactorConfig } from '../config.js';
import { logDebug, lspCommandOverride } from '../config.js';
import {
  languageIdFor,
  type LanguageDef,
  type LspServerSpec,
} from '../languages.js';
import { pathToUri, uriToPath, realPath, type LspWorkspaceEdit } from '../edit.js';
import { LspConnection, resolveOnPath } from './client.js';

export interface ResolvedServer {
  command: string;
  args: string[];
  via: 'override' | 'path' | 'npx';
}

export type Availability =
  | { available: true; via: ResolvedServer['via']; command: string; args: string[] }
  | { available: false; installHint: string };

export function resolveServer(
  spec: LspServerSpec,
  config: RefactorConfig,
  env: NodeJS.ProcessEnv = process.env,
): Availability {
  const override = lspCommandOverride(spec.id, env);
  if (override) return { available: true, via: 'override', command: override.command, args: override.args };

  for (const candidate of spec.commandCandidates ?? []) {
    const found = resolveOnPath(candidate, env);
    if (found) return { available: true, via: 'path', command: found, args: spec.commandArgs ?? [] };
  }
  if (config.autoInstall && spec.npxPackage) {
    // `npx -y -p <pkg> <bin>` selects the exact bin inside multi-bin packages
    // (vscode-langservers-extracted, pyright) and works for single-bin ones too.
    const args = spec.npxBin
      ? ['-y', '-p', spec.npxPackage, spec.npxBin, ...(spec.npxArgs ?? [])]
      : ['-y', spec.npxPackage, ...(spec.npxArgs ?? [])];
    return { available: true, via: 'npx', command: 'npx', args };
  }
  return { available: false, installHint: spec.installHint };
}

/**
 * typescript-language-server refuses to start when the workspace has no
 * TypeScript installation. refactor-mcp bundles typescript as a runtime
 * dependency, so fall back to its tsserver when the project has none —
 * a project's own typescript (found walking up from the root) still wins.
 */
function tsInitializationOptions(root: string): Record<string, unknown> | undefined {
  let dir = root;
  for (;;) {
    if (existsSync(join(dir, 'node_modules', 'typescript', 'lib', 'tsserver.js'))) return undefined;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    const require = createRequire(import.meta.url);
    const tsserverDir = dirname(require.resolve('typescript/lib/tsserver.js'));
    return { tsserver: { path: tsserverDir } };
  } catch {
    return undefined;
  }
}

const ROOT_MARKERS = [
  '.git', 'package.json', 'tsconfig.json', 'pyproject.toml', 'setup.py', 'setup.cfg',
  'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json',
  'pubspec.yaml', 'mix.exs', 'Gemfile', 'Pipfile', '*.sln',
];

/** Nearest ancestor containing a project marker; falls back to the file's dir. */
export function findProjectRoot(filePath: string): string {
  let dir = dirname(realPath(filePath));
  let fallback = dir;
  for (;;) {
    for (const marker of ROOT_MARKERS) {
      if (marker.includes('*')) continue;
      if (existsSync(join(dir, marker))) return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return fallback;
    dir = parent;
  }
}

interface OpenDoc {
  version: number;
  text: string;
}

export interface ServerSession {
  key: string;
  lang: LanguageDef;
  root: string;
  conn: LspConnection;
  docs: Map<string, OpenDoc>;
}

export type WorkspaceEditApplier = (
  edit: LspWorkspaceEdit,
) => Promise<{ applied: boolean; files: string[] }>;

export class LspManager {
  private sessions = new Map<string, ServerSession>();
  private starting = new Map<string, Promise<ServerSession>>();
  private diagnostics = new Map<string, unknown[]>();

  /** Set by the refactoring service so server-initiated applyEdit requests work. */
  workspaceEditApplier: WorkspaceEditApplier | undefined;
  /** Edits the server asked us to apply during the current tool call. */
  serverAppliedEdits: Array<{ files: string[] }> = [];

  constructor(private readonly config: RefactorConfig) {}

  availability(lang: LanguageDef): Availability {
    return resolveServer(lang.lsp, this.config, this.config.env);
  }

  async sessionFor(lang: LanguageDef, filePath: string): Promise<ServerSession> {
    const root = findProjectRoot(filePath);
    const key = `${lang.lsp.id}::${root}`;
    const existing = this.sessions.get(key);
    if (existing && existing.conn.alive) return existing;
    const pending = this.starting.get(key);
    if (pending) return pending;

    const start = this.startServer(lang, root, key).finally(() => {
      this.starting.delete(key);
    });
    this.starting.set(key, start);
    return start;
  }

  private async startServer(lang: LanguageDef, root: string, key: string): Promise<ServerSession> {
    const resolved = resolveServer(lang.lsp, this.config, this.config.env);
    if (!resolved.available) {
      throw new Error(
        `No language server available for ${lang.id} (${lang.lsp.displayName}). ` +
        `Install it: ${resolved.installHint}. ` +
        `Or set REFACTOR_MCP_LSP_${lang.lsp.id.toUpperCase()}_COMMAND to your server command.`,
      );
    }
    logDebug(this.config, `starting ${resolved.command} ${resolved.args.join(' ')} for ${lang.id} at ${root} (via ${resolved.via})`);

    const sessionRef: { session?: ServerSession } = {};
    const conn = new LspConnection(
      this.config,
      resolved.command,
      resolved.args,
      `${lang.lsp.id}@${basename(root)}`,
      (method, params) => this.handleServerRequest(method, params),
      (method, params) => this.handleServerNotification(method, params, sessionRef.session),
    );
    const session: ServerSession = { key, lang, root, conn, docs: new Map() };
    sessionRef.session = session;
    this.sessions.set(key, session);

    try {
      await conn.request('initialize', {
        processId: process.pid,
        ...(lang.lsp.id === 'typescript' ? { initializationOptions: tsInitializationOptions(root) } : {}),
        rootUri: pathToUri(root),
        rootPath: root,
        workspaceFolders: [{ uri: pathToUri(root), name: basename(root) }],
        capabilities: {
          workspace: {
            applyEdit: true,
            workspaceEdit: { documentChanges: true, failureHandling: 'textOnlyTransactional' },
            configuration: true,
            didChangeConfiguration: { dynamicRegistration: false },
            didChangeWatchedFiles: { dynamicRegistration: false },
            workspaceFolders: true,
            symbol: { dynamicRegistration: false },
          },
          textDocument: {
            synchronization: { didOpen: true, didChange: true, didSave: true, didClose: true },
            rename: { prepareSupport: true },
            references: { dynamicRegistration: false },
            definition: { linkSupport: true },
            typeDefinition: { linkSupport: true },
            implementation: { linkSupport: true },
            codeAction: {
              dynamicRegistration: false,
              codeActionLiteralSupport: {
                codeActionKind: {
                  valueSet: ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'],
                },
              },
            },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            formatting: { dynamicRegistration: false },
            publishDiagnostics: { relatedInformationSupport: false },
            hover: { contentFormat: ['markdown', 'plaintext'] },
          },
          window: { workDoneProgress: false },
        },
      });
      conn.notify('initialized', {});
    } catch (error) {
      this.sessions.delete(key);
      try { await conn.dispose(); } catch { /* ignore */ }
      throw new Error(
        `Failed to initialise ${lang.lsp.displayName} for ${lang.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return session;
  }

  private handleServerNotification(
    method: string,
    params: unknown,
    _session?: ServerSession,
  ): void {
    if (method === 'textDocument/publishDiagnostics') {
      const p = params as { uri: string; diagnostics?: unknown[] };
      if (p?.uri) this.diagnostics.set(p.uri, p.diagnostics ?? []);
    }
    // $/progress, window/showMessage etc. are intentionally ignored.
  }

  private async handleServerRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'workspace/applyEdit': {
        const edit = (params as { edit?: LspWorkspaceEdit })?.edit;
        if (!this.workspaceEditApplier || !edit) return { applied: false };
        const result = await this.workspaceEditApplier(edit);
        if (result.applied) this.serverAppliedEdits.push({ files: result.files });
        return { applied: result.applied };
      }
      case 'workspace/configuration': {
        const items = (params as { items?: unknown[] })?.items ?? [];
        return items.map(() => null);
      }
      case 'workspace/workspaceFolders':
        return [...this.sessions.values()].map((s) => ({ uri: pathToUri(s.root), name: basename(s.root) }));
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/workDoneProgress/create':
        return null;
      default:
        logDebug(this.config, `unhandled server request: ${method}`);
        return null;
    }
  }

  /** Open (or re-sync) a document on its server. Returns the current text. */
  async ensureOpen(session: ServerSession, filePath: string, lang: LanguageDef): Promise<string> {
    const abs = realPath(filePath);
    const uri = pathToUri(abs);
    const text = readFileSync(abs, 'utf8');
    const open = session.docs.get(uri);
    if (!open) {
      session.conn.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: languageIdFor(lang, abs), version: 1, text },
      });
      session.docs.set(uri, { version: 1, text });
    } else if (open.text !== text) {
      const version = open.version + 1;
      session.conn.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      session.docs.set(uri, { version, text });
    }
    return text;
  }

  /** Push our own written content to the server so its state stays current. */
  syncAfterWrite(filePath: string, text: string): void {
    const uri = pathToUri(realPath(filePath));
    for (const session of this.sessions.values()) {
      const open = session.docs.get(uri);
      if (!open) continue;
      const version = open.version + 1;
      session.conn.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      session.docs.set(uri, { version, text });
    }
  }

  getDiagnostics(filePath: string): unknown[] {
    return this.diagnostics.get(pathToUri(realPath(filePath))) ?? [];
  }

  async request<T = unknown>(
    lang: LanguageDef,
    filePath: string,
    method: string,
    params: (uri: string) => unknown,
  ): Promise<T> {
    const session = await this.sessionFor(lang, filePath);
    await this.ensureOpen(session, filePath, lang);
    const uri = pathToUri(realPath(filePath));
    return (await session.conn.request(method, params(uri))) as T;
  }

  async shutdownAll(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map((s) => s.conn.dispose()));
  }
}

export { uriToPath };
