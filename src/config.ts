// Runtime configuration from environment variables. No secrets are handled;
// the only credential-like value would be a custom LSP command itself.

export interface RefactorConfig {
  /** Per-request timeout for LSP calls, ms. */
  requestTimeoutMs: number;
  /** Fetch npm-provided language servers via `npx -y` when not on PATH. */
  autoInstall: boolean;
  /** If set, files outside these roots are rejected (reads and writes). */
  allowedRoots: string[];
  /** Directory containing tree-sitter grammar .wasm files (<name>.wasm). */
  treeSitterGrammarDir?: string;
  /** 1 = verbose diagnostics on stderr (stdout is the MCP/LSP channel). */
  debug: boolean;
  /** Environment the config was loaded from (per-language LSP overrides etc.). */
  env: NodeJS.ProcessEnv;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RefactorConfig {
  const timeoutRaw = Number(env.REFACTOR_MCP_REQUEST_TIMEOUT_MS ?? '30000');
  const roots = (env.REFACTOR_MCP_ALLOWED_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    requestTimeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000,
    autoInstall: parseBool(env.REFACTOR_MCP_AUTO_INSTALL, true),
    allowedRoots: roots,
    treeSitterGrammarDir: env.REFACTOR_MCP_TREESITTER_GRAMMARS || undefined,
    debug: parseBool(env.REFACTOR_MCP_DEBUG, false),
    env,
  };
}

/**
 * Per-language server override: REFACTOR_MCP_LSP_<ID>_COMMAND="cmd arg1 arg2".
 * Splitting is deliberately simple (no quoting) — use a wrapper script for
 * anything more complex.
 */
export function lspCommandOverride(
  serverId: string,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } | undefined {
  const raw = env[`REFACTOR_MCP_LSP_${serverId.toUpperCase()}_COMMAND`];
  if (!raw || !raw.trim()) return undefined;
  const parts = raw.trim().split(/\s+/);
  return { command: parts[0], args: parts.slice(1) };
}

export function logDebug(config: RefactorConfig, message: string): void {
  if (config.debug) process.stderr.write(`refactor-mcp: ${message}\n`);
}
