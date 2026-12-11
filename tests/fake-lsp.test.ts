import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { RefactorService } from '../src/refactor.js';

const here = dirname(fileURLToPath(import.meta.url));
const fakeServer = join(here, 'fixtures', 'fake-lsp.mjs');

let service: RefactorService;
let dir: string;
let aPath: string;
let bPath: string;

const A_SRC = 'function foo() { return 1; }\nconst x = foo() + foo();\nconst FAKE_INLINE_TARGET = x;\n';
const B_SRC = 'import { foo } from "./a";\nexport const y = foo();\n';

function positionOf(text: string, needle: string): { line: number; character: number } {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle ${needle} not found`);
  const before = text.slice(0, idx);
  const line = before.split('\n').length - 1;
  const character = idx - (before.lastIndexOf('\n') + 1);
  return { line, character };
}

beforeAll(async () => {
  // realpath: the service reports real paths, but macOS tmpdir() is a
  // /var -> /private/var symlink, so compare like with like.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'refactor-mcp-test-')));
  aPath = join(dir, 'a.ts');
  bPath = join(dir, 'b.ts');
  writeFileSync(aPath, A_SRC);
  writeFileSync(bPath, B_SRC);

  const config = loadConfig({
    ...process.env,
    REFACTOR_MCP_LSP_TYPESCRIPT_COMMAND: `node ${fakeServer}`,
    REFACTOR_MCP_REQUEST_TIMEOUT_MS: '10000',
  });
  service = new RefactorService(config);
  // Open both documents so the fake server knows about b.ts for cross-file rename.
  await service.serverStatus(aPath);
  await service.serverStatus(bPath);
});

afterAll(async () => {
  await service.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('fake LSP end-to-end (framing, rename, extract, inline-via-command)', () => {
  it('document_symbols returns the fake outline', async () => {
    const result = (await service.documentSymbols(aPath)) as { symbols: Array<{ name: string }> };
    expect(result.symbols.map((s) => s.name)).toContain('foo');
  });

  it('find_references locates all occurrences in the file', async () => {
    const result = (await service.references(aPath, { position: positionOf(A_SRC, 'foo') })) as { count: number };
    expect(result.count).toBe(3);
  });

  it('rename previews on dryRun and writes directly by default', async () => {
    const position = positionOf(A_SRC, 'foo');
    const preview = (await service.rename(aPath, { position, newName: 'baz', dryRun: true })) as {
      applied: boolean;
      changes: Array<{ file: string }>;
    };
    expect(preview.applied).toBe(false);
    expect(preview.changes.some((c) => c.file === bPath)).toBe(true);
    expect(readFileSync(aPath, 'utf8')).toBe(A_SRC);
    expect(readFileSync(bPath, 'utf8')).toBe(B_SRC);

    const applied = (await service.rename(aPath, { position, newName: 'baz' })) as { applied: boolean };
    expect(applied.applied).toBe(true);
    expect(readFileSync(aPath, 'utf8')).toContain('function baz()');
    expect(readFileSync(aPath, 'utf8')).toContain('baz() + baz()');
    expect(readFileSync(bPath, 'utf8')).toContain('baz()');
    expect(readFileSync(bPath, 'utf8')).not.toContain('foo');
  });

  it('extract_variable applies the refactor.extract edit', async () => {
    const current = readFileSync(aPath, 'utf8');
    const start = positionOf(current, 'baz() + baz()');
    const endPos = positionOf(current, 'baz() + baz();');
    const range = { start, end: { line: endPos.line, character: endPos.character + 'baz() + baz()'.length } };
    const result = (await service.extractVariable({ filePath: aPath, range })) as {
      appliedAction: { title: string };
      changes: Array<{ diff: string }>;
    };
    expect(result.appliedAction.title).toContain('Extract');
    expect(readFileSync(aPath, 'utf8')).toContain('extractedValue');
    expect(result.changes[0].diff).toContain('+');
  });

  it('inline_variable executes the command and applies the server-pushed workspace edit', async () => {
    const result = (await service.inlineVariable({
      filePath: aPath,
      position: positionOf(readFileSync(aPath, 'utf8'), 'FAKE_INLINE_TARGET'),
    })) as { appliedAction: { title: string }; serverInitiated: unknown[] };
    expect(result.appliedAction.title).toContain('Inline');
    expect(result.serverInitiated).toHaveLength(1);
    expect(readFileSync(aPath, 'utf8')).toContain('const inlined');
    expect(readFileSync(aPath, 'utf8')).not.toContain('FAKE_INLINE_TARGET');
  });

  it('lsp_request passes through raw methods', async () => {
    const result = (await service.lspRequest(aPath, {
      method: 'textDocument/prepareRename',
      params: { textDocument: { uri: '$URI' }, position: positionOf(readFileSync(aPath, 'utf8'), 'baz') },
    })) as { result: { placeholder?: string } };
    expect(result.result.placeholder).toBe('baz');
  });
});
