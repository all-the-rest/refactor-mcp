import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { RefactorService } from '../src/refactor.js';

// Tree-sitter grammars are optional per-language packages: only run when
// e.g. tree-sitter-python is installed locally (or a grammar dir is set).
const hasGrammars =
  existsSync(join(process.cwd(), 'node_modules', 'tree-sitter-python', 'tree-sitter-python.wasm')) ||
  !!process.env.REFACTOR_MCP_TREESITTER_GRAMMARS;
const describeTs = hasGrammars ? describe : describe.skip;

describeTs('tree-sitter AST inspection (optional grammars installed)', () => {
  let service: RefactorService;
  let dir: string;
  let filePath: string;

  afterAll(async () => {
    await service?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('parses python, outlines declarations and finds the node at a position', async () => {
    dir = mkdtempSync(join(tmpdir(), 'refactor-ts-'));
    filePath = join(dir, 'sample.py');
    const src = 'def foo(x):\n    return x + 1\n\nclass Bar:\n    def method(self):\n        return foo(2)\n';
    writeFileSync(filePath, src);
    service = new RefactorService(loadConfig({ ...process.env }));

    const info = (await service.astParse(filePath)) as { grammar: string; rootType: string };
    expect(info.grammar).toBe('python');
    expect(info.rootType).toBe('module');

    const outline = (await service.astOutline(filePath)) as { symbols: Array<{ name: string; type: string }> };
    const names = outline.symbols.map((s) => s.name);
    expect(names).toContain('foo');
    expect(names).toContain('Bar');

    const node = (await service.astNodeAt(filePath, { line: 5, character: 18 })) as {
      nodeType: string;
      text: string;
      ancestors: string[];
    };
    expect(node.text).toContain('2');
    expect(node.ancestors).toContain('call');
    expect(node.nodeType.length).toBeGreaterThan(0);
  }, 60_000);
});
