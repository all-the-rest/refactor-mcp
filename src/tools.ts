import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { RefactorService } from './refactor.js';

const positionObject = z.object({
  line: z.number().int().min(0).describe('0-based line (LSP convention)'),
  character: z.number().int().min(0).describe('0-based UTF-16 code-unit column (LSP convention)'),
});

const position = positionObject.describe('LSP position, 0-based');

const range = z
  .object({
    start: positionObject,
    end: positionObject,
  })
  .describe('LSP range, 0-based, end exclusive');

const filePath = z.string().min(1).describe('Absolute (or cwd-relative) path to a source file');
const dryRun = z
  .boolean()
  .default(false)
  .describe('Preview only: compute and return the diff without writing. Default false = write directly (changes are returned as diffs).');

const positionOrSymbol = {
  position: position.optional().describe('Position of the symbol (0-based). Preferred over symbolName.'),
  symbolName: z.string().optional().describe('Alternative: resolve the position from the first matching document symbol by this name.'),
};

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function fail(error: unknown): CallToolResult {
  return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
}

async function wrap(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (error) {
    return fail(error);
  }
}

export function registerTools(server: McpServer, service: RefactorService): void {
  server.registerTool(
    'list_languages',
    {
      description:
        'List all supported languages, their extensions, the language server used for semantic refactorings, whether that server is available (PATH, env override or npx auto-install), and the install hint when it is not. Start here to see what works in this environment.',
      inputSchema: {},
    },
    async () => wrap(async () => service.listLanguages()),
  );

  server.registerTool(
    'server_status',
    {
      description:
        'Check the language server for a file: availability, how it was resolved (path/npx/override), project root, and current diagnostics. Without filePath, returns the full language/server table. Spawns the server if needed.',
      inputSchema: { filePath: filePath.optional() },
    },
    async (args) => wrap(async () => service.serverStatus(args.filePath)),
  );

  server.registerTool(
    'rename_symbol',
    {
      description:
        'Semantic rename via the language server (textDocument/rename): renames the symbol at the position across the whole workspace/project, respecting scope, shadowing and imports — not a text search. Writes directly by default and returns the applied diff; set dryRun=true to preview. Use document_symbols or find_references to locate the position if unsure.',
      inputSchema: {
        filePath,
        ...positionOrSymbol,
        newName: z.string().min(1).describe('The new name for the symbol'),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.rename(args.filePath, args)),
  );

  server.registerTool(
    'find_references',
    {
      description:
        'Find all semantic references to the symbol at the position (textDocument/references), workspace-wide. Returns file + range per reference.',
      inputSchema: {
        filePath,
        ...positionOrSymbol,
        includeDeclaration: z.boolean().default(true).describe('Include the declaration itself'),
      },
    },
    async (args) => wrap(async () => service.references(args.filePath, args)),
  );

  server.registerTool(
    'goto_definition',
    {
      description:
        'Go to definition (or typeDefinition / implementation / declaration) of the symbol at the position, via the language server. Returns target file(s) and ranges.',
      inputSchema: {
        filePath,
        ...positionOrSymbol,
        kind: z.enum(['definition', 'typeDefinition', 'implementation', 'declaration']).default('definition'),
      },
    },
    async (args) => wrap(async () => service.definition(args.filePath, args)),
  );

  server.registerTool(
    'hover',
    {
      description: 'Hover info (types, docs) for the symbol at the position, via the language server.',
      inputSchema: { filePath, ...positionOrSymbol },
    },
    async (args) => wrap(async () => service.hover(args.filePath, args)),
  );

  server.registerTool(
    'document_symbols',
    {
      description:
        'Outline of a file via the language server (textDocument/documentSymbol): classes, functions, methods, variables with ranges and nesting. Use this to find positions for rename/references/definition.',
      inputSchema: { filePath },
    },
    async (args) => wrap(async () => service.documentSymbols(args.filePath)),
  );

  server.registerTool(
    'workspace_symbols',
    {
      description:
        'Search symbols workspace/project-wide by name (workspace/symbol). The filePath only selects the project/language server; query is the name fragment.',
      inputSchema: {
        filePath,
        query: z.string().describe('Symbol name fragment to search for'),
      },
    },
    async (args) => wrap(async () => service.workspaceSymbols(args.filePath, args.query)),
  );

  server.registerTool(
    'list_code_actions',
    {
      description:
        'List the refactorings/quickfixes the language server offers at a position or range (textDocument/codeAction): extract variable/function, inline, organize imports, rewriteings, etc. Extract/inline usually need a range covering the expression or statement. Use this to discover what a language server supports, then apply_code_action to run one.',
      inputSchema: {
        filePath,
        position: position.optional(),
        range: range.optional(),
        kind: z.string().optional().describe('Optional kind filter, e.g. "refactor.extract", "refactor.inline", "quickfix", "source.organizeImports"'),
      },
    },
    async (args) => wrap(async () => service.listCodeActions(args.filePath, args)),
  );

  server.registerTool(
    'apply_code_action',
    {
      description:
        'Apply one code action/refactoring offered by the language server at a position/range. Select it by actionIndex (from list_code_actions), exact actionTitle, actionKind, or titleContains. Writes directly by default (server WorkspaceEdit or workspace/executeCommand, including edits the server pushes back via workspace/applyEdit) and returns the applied diff. dryRun previews edit-based actions only.',
      inputSchema: {
        filePath,
        position: position.optional(),
        range: range.optional(),
        kind: z.string().optional().describe('Kind filter passed to the server when fetching actions'),
        actionIndex: z.number().int().min(0).optional(),
        actionTitle: z.string().optional(),
        actionKind: z.string().optional(),
        titleContains: z.string().optional().describe('Case-insensitive substring of the action title'),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.applyCodeAction(args.filePath, args)),
  );

  server.registerTool(
    'extract_variable',
    {
      description:
        'Extract the expression covered by range/position into a variable/constant, using the language server\'s refactor.extract action. Writes directly (dryRun to preview) and returns the diff. Prefer a range exactly covering the expression.',
      inputSchema: {
        filePath,
        position: position.optional(),
        range: range.optional(),
        titleContains: z.string().optional().describe('Disambiguate if several extract actions exist, e.g. "constant"'),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.extractVariable(args)),
  );

  server.registerTool(
    'extract_function',
    {
      description:
        'Extract the statements covered by range/position into a new function/method, using the language server\'s refactor.extract action. Writes directly (dryRun to preview) and returns the diff.',
      inputSchema: {
        filePath,
        position: position.optional(),
        range: range.optional(),
        titleContains: z.string().optional(),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.extractFunction(args)),
  );

  server.registerTool(
    'inline_variable',
    {
      description:
        'Inline the variable at the position (replace its uses by its initializer and remove the declaration), using the language server\'s refactor.inline action. Writes directly (dryRun to preview) and returns the diff.',
      inputSchema: {
        filePath,
        position: position.optional(),
        range: range.optional(),
        titleContains: z.string().optional(),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.inlineVariable(args)),
  );

  server.registerTool(
    'format_document',
    {
      description:
        'Format the whole document (or the given range) via the language server (textDocument/formatting / rangeFormatting). Writes directly by default and returns the diff.',
      inputSchema: {
        filePath,
        range: range.optional(),
        tabSize: z.number().int().min(1).max(16).default(4),
        insertSpaces: z.boolean().default(true),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.formatDocument(args.filePath, args)),
  );

  server.registerTool(
    'diagnostics',
    {
      description:
        'Return the diagnostics the language server has published for a file (ensures the server is running and the document is open, then waits briefly for publishDiagnostics). Use after a refactoring to verify the result compiles/checks clean.',
      inputSchema: { filePath },
    },
    async (args) => wrap(async () => service.diagnostics(args.filePath)),
  );

  server.registerTool(
    'lsp_request',
    {
      description:
        'Escape hatch: send any raw LSP request to the file\'s language server (e.g. textDocument/prepareRename, textDocument/signatureHelp, callHierarchy/incomingCalls, workspace/executeCommand with a custom command). In params, the string "$URI" (or substrings containing it) is replaced with the file\'s URI; if params is omitted, {textDocument:{uri}} is sent. Set applyIfWorkspaceEdit=true to write the result directly if it is a WorkspaceEdit.',
      inputSchema: {
        filePath,
        method: z.string().min(1).describe('LSP method, e.g. "textDocument/prepareRename"'),
        params: z.unknown().optional().describe('JSON params; use "$URI" placeholders for the document URI'),
        applyIfWorkspaceEdit: z.boolean().default(false),
        dryRun,
      },
    },
    async (args) => wrap(async () => service.lspRequest(args.filePath, args)),
  );

  server.registerTool(
    'ast_parse',
    {
      description:
        'Read-only tree-sitter parse info (root type, named children count, truncated s-expression). Syntactic only — no semantic/refactoring power; needs a tree-sitter grammar WASM (install e.g. tree-sitter-python, see README).',
      inputSchema: { filePath },
    },
    async (args) => wrap(async () => service.astParse(args.filePath)),
  );

  server.registerTool(
    'ast_outline',
    {
      description:
        'Read-only syntactic outline from tree-sitter (declaration-like nodes with names/ranges). Syntactic fallback when no language server is available; prefer document_symbols (semantic) when a server exists.',
      inputSchema: { filePath },
    },
    async (args) => wrap(async () => service.astOutline(args.filePath)),
  );

  server.registerTool(
    'ast_node_at',
    {
      description:
        'Read-only: deepest tree-sitter node at a position, with its type, text, range, ancestors and named children. Syntactic inspection only (byte columns); for semantics use hover/definition/references.',
      inputSchema: { filePath, position },
    },
    async (args) => wrap(async () => service.astNodeAt(args.filePath, args.position)),
  );
}
