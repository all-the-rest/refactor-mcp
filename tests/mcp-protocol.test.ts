import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const serverEntry = join(here, '..', 'dist', 'index.js');
const fakeServer = join(here, 'fixtures', 'fake-lsp.mjs');

let client: Client;
let dir: string;
let filePath: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'refactor-mcp-proto-'));
  filePath = join(dir, 'a.ts');
  writeFileSync(filePath, 'function foo() { return 1; }\nconst x = foo();\n');

  const transport = new StdioClientTransport({
    command: 'node',
    args: [serverEntry],
    env: {
      ...process.env,
      REFACTOR_MCP_LSP_TYPESCRIPT_COMMAND: `node ${fakeServer}`,
    },
  });
  client = new Client({ name: 'refactor-mcp-test', version: '0.1.0' });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function textOf(result: { content: unknown }): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content?.[0]?.text ?? '';
}

describe('MCP protocol over stdio', () => {
  it('lists all refactoring + inspection tools', async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'apply_code_action',
      'ast_node_at',
      'ast_outline',
      'ast_parse',
      'diagnostics',
      'document_symbols',
      'extract_function',
      'extract_variable',
      'find_references',
      'format_document',
      'goto_definition',
      'hover',
      'inline_variable',
      'list_code_actions',
      'list_languages',
      'lsp_request',
      'rename_symbol',
      'server_status',
      'workspace_symbols',
    ]);
  });

  it('rename_symbol writes through the MCP boundary', async () => {
    const result = await client.callTool({
      name: 'rename_symbol',
      arguments: {
        filePath,
        position: { line: 0, character: 9 },
        newName: 'renamedByMcp',
      },
    });
    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(textOf(result as { content: unknown })) as { applied: boolean };
    expect(parsed.applied).toBe(true);
    expect(readFileSync(filePath, 'utf8')).toContain('function renamedByMcp()');
    expect(readFileSync(filePath, 'utf8')).toContain('renamedByMcp()');
  });

  it('list_languages reports the typescript override as available', async () => {
    const result = await client.callTool({ name: 'list_languages', arguments: {} });
    const parsed = JSON.parse(textOf(result as { content: unknown })) as {
      languages: Array<{ id: string; serverAvailable: boolean; via?: string }>;
    };
    const ts = parsed.languages.find((l) => l.id === 'typescript');
    expect(ts?.serverAvailable).toBe(true);
    expect(ts?.via).toBe('override');
    expect(parsed.languages.length).toBeGreaterThanOrEqual(25);
  });
});
