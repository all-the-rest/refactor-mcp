import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { RefactorService } from '../src/refactor.js';

// Real-server smoke tests: only run with REFACTOR_REAL_LSP=1 (downloads
// typescript-language-server / pyright via npx on first run).
const enabled = process.env.REFACTOR_REAL_LSP === '1';
const describeReal = enabled ? describe : describe.skip;

function posOf(text: string, needle: string, fromIndex = 0): { line: number; character: number } {
  const idx = text.indexOf(needle, fromIndex);
  if (idx < 0) throw new Error(`needle ${needle} not found`);
  const before = text.slice(0, idx);
  return { line: before.split('\n').length - 1, character: idx - (before.lastIndexOf('\n') + 1) };
}

describeReal('real typescript-language-server via npx', () => {
  let service: RefactorService;
  let dir: string;
  const A = 'export function foo(): number { return 1; }\n';
  const B = 'import { foo } from "./a.js";\nexport const x = foo() + foo();\n';

  afterAll(async () => {
    await service?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('renames across files and extracts a variable (workspace without local typescript)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'refactor-real-ts-'));
    const aPath = join(dir, 'a.ts');
    const bPath = join(dir, 'b.ts');
    writeFileSync(aPath, A);
    writeFileSync(bPath, B.replace('./a.js', './a'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', strict: true }, include: ['.'] }),
    );

    service = new RefactorService(loadConfig({
      ...process.env,
      REFACTOR_MCP_AUTO_INSTALL: '1',
      REFACTOR_MCP_REQUEST_TIMEOUT_MS: '120000',
    }));

    const status = (await service.serverStatus(bPath)) as { available: boolean; via: string };
    expect(status.available).toBe(true);

    const symbols = (await service.documentSymbols(bPath)) as { symbols: unknown[] };
    expect(symbols.symbols.length).toBeGreaterThan(0);

    // Rename at the *declaration* in a.ts: TS renames an import binding
    // locally when invoked at a usage site, so declaration-site is the
    // workspace-wide rename (and the one editors mean).
    const renamed = (await service.rename(aPath, {
      position: posOf(A, 'foo'),
      newName: 'baz',
    })) as { applied: boolean; changes: Array<{ file: string }> };
    expect(renamed.applied).toBe(true);
    expect(readFileSync(aPath, 'utf8')).toContain('function baz');
    expect(readFileSync(bPath, 'utf8')).toContain('baz() + baz()');
    expect(readFileSync(bPath, 'utf8')).not.toContain('foo()');

    const after = readFileSync(bPath, 'utf8');
    const start = posOf(after, 'baz() + baz()');
    const range = { start, end: { line: start.line, character: start.character + 'baz() + baz()'.length } };
    const actions = (await service.listCodeActions(bPath, { range })) as { actions: Array<{ title: string }> };
    expect(actions.actions.some((a) => /extract/i.test(a.title))).toBe(true);

    const extracted = (await service.extractVariable({ filePath: bPath, range, titleContains: 'variable' })) as {
      appliedAction: { title: string };
    };
    expect(extracted.appliedAction.title).toMatch(/extract/i);
    const finalB = readFileSync(bPath, 'utf8');
    expect(finalB).toMatch(/const \w+ = baz\(\) \+ baz\(\)/);
    expect(finalB).toMatch(/export const x = \w+;/);
    expect(finalB).not.toContain('export const x = baz()');
  }, 300_000);
});

describeReal('language server on-demand download (yaml via npx)', () => {
  let service: RefactorService;
  let dir: string;

  afterAll(async () => {
    await service?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('downloads and starts the YAML language server when it is not installed', async () => {
    dir = mkdtempSync(join(tmpdir(), 'refactor-real-yaml-'));
    const file = join(dir, 'config.yaml');
    writeFileSync(file, 'foo: 1\nbar:\n  baz: true\n');

    service = new RefactorService(loadConfig({
      ...process.env,
      REFACTOR_MCP_AUTO_INSTALL: '1',
      REFACTOR_MCP_REQUEST_TIMEOUT_MS: '120000',
    }));

    const status = (await service.serverStatus(file)) as { available: boolean; via: string };
    expect(status.available).toBe(true);
    expect(status.via).toBe('npx');

    const symbols = (await service.documentSymbols(file)) as { symbols: Array<{ name: string }> };
    expect(symbols.symbols.map((s) => s.name)).toContain('foo');
    expect(symbols.symbols.map((s) => s.name)).toContain('bar');
  }, 300_000);
});

describeReal('real pyright via npx', () => {
  let service: RefactorService;
  let dir: string;

  afterAll(async () => {
    await service?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('renames a python function across files', async () => {
    dir = mkdtempSync(join(tmpdir(), 'refactor-real-py-'));
    const aPath = join(dir, 'a.py');
    const bPath = join(dir, 'b.py');
    const A = 'def foo() -> int:\n    return 1\n';
    const B = 'from a import foo\n\nx = foo() + foo()\n';
    writeFileSync(aPath, A);
    writeFileSync(bPath, B);
    writeFileSync(join(dir, 'pyproject.toml'), '[project]\nname = "smoke"\nversion = "0.1.0"\n');

    service = new RefactorService(loadConfig({
      ...process.env,
      REFACTOR_MCP_AUTO_INSTALL: '1',
      REFACTOR_MCP_REQUEST_TIMEOUT_MS: '120000',
    }));

    const renamed = (await service.rename(aPath, { position: posOf(A, 'foo'), newName: 'bar' })) as { applied: boolean };
    expect(renamed.applied).toBe(true);
    expect(readFileSync(aPath, 'utf8')).toContain('def bar()');
    expect(readFileSync(bPath, 'utf8')).toContain('bar() + bar()');
    expect(readFileSync(bPath, 'utf8')).not.toContain('foo');
  }, 300_000);
});
