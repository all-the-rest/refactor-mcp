// Tree-sitter AST *inspection* only (parse, node-at-position, outline).
//
// Refactorings are never derived from tree-sitter guesses — writes go
// through real language servers (see lsp/). Grammars are loaded lazily:
// from REFACTOR_MCP_TREESITTER_GRAMMARS, or from per-language
// `tree-sitter-<lang>` npm packages (they ship a .wasm built for the
// current web-tree-sitter ABI – do NOT use the outdated tree-sitter-wasms
// bundle, its grammars predate the current ABI and fail to load).

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { RefactorConfig } from './config.js';
import { languageForFile } from './languages.js';
import type { LspPosition } from './edit.js';

// Minimal structural typings for web-tree-sitter (avoids version drift).
interface TsNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  startIndex: number;
  endIndex: number;
  childCount: number;
  namedChildCount: number;
  parent: TsNode | null;
  isNamed: boolean;
  childForFieldName(name: string): TsNode | null;
  namedChild(i: number): TsNode | null;
  child(i: number): TsNode | null;
  descendantsOfType(types: string[] | string, start?: { row: number; column: number }, end?: { row: number; column: number }): TsNode[];
  toString(): string;
}
interface TsParser {
  setLanguage(lang: unknown): void;
  parse(source: string): { rootNode: TsNode } | null;
}
interface TsModule {
  Parser: { init(): Promise<void>; new (): TsParser };
  Language: { load(path: string): Promise<unknown> };
}

const DECLARATIONISH = /(declaration|definition|function|method|class|interface|struct|enum|trait|impl|type|module|namespace|object)/i;

export class TreeSitterInspector {
  private modulePromise: Promise<TsModule> | undefined;
  private parserInstance: TsParser | undefined;
  private languages = new Map<string, unknown>();

  constructor(private readonly config: RefactorConfig) {}

  /** Import + Parser.init() must happen before any Language.load (0.27 API). */
  private async module(): Promise<TsModule> {
    this.modulePromise ??= (async () => {
      const mod = (await import('web-tree-sitter')) as unknown as TsModule;
      await mod.Parser.init();
      return mod;
    })();
    return this.modulePromise;
  }

  private async parser(): Promise<TsParser> {
    if (!this.parserInstance) {
      const mod = await this.module();
      this.parserInstance = new mod.Parser();
    }
    return this.parserInstance;
  }

  private grammarCandidates(grammar: string): string[] {
    const names = [`tree-sitter-${grammar}.wasm`, `${grammar}.wasm`, `tree-sitter-${grammar.replace(/_/g, '-')}.wasm`];
    const out: string[] = [];
    if (this.config.treeSitterGrammarDir) {
      for (const n of names) out.push(join(this.config.treeSitterGrammarDir, n));
    }
    const require = createRequire(import.meta.url);
    const bases: string[] = [];
    try {
      bases.push(dirname(require.resolve(`tree-sitter-${grammar}/package.json`)));
    } catch { /* optional grammar package not installed */ }
    for (const base of bases) {
      for (const n of names) out.push(join(base, n));
    }
    // cwd-relative node_modules (typical when run from a project checkout)
    for (const n of names) {
      out.push(join(process.cwd(), 'node_modules', `tree-sitter-${grammar}`, n));
    }
    return out;
  }

  private async languageFor(filePath: string): Promise<{ lang: unknown; grammar: string }> {
    const def = languageForFile(filePath);
    const grammars = def?.treeSitterGrammars ?? [];
    if (!grammars.length) {
      throw new Error(`no tree-sitter grammar known for ${filePath}; supported grammars: typescript, tsx, python, go, rust, c, cpp, java, c_sharp, ruby, php, lua, yaml, json, html, css, bash, hcl, ...`);
    }
    const mod = await this.module();
    for (const grammar of grammars) {
      const cached = this.languages.get(grammar);
      if (cached) return { lang: cached, grammar };
      const wasm = this.grammarCandidates(grammar).find((p) => existsSync(p));
      if (!wasm) continue;
      let lang: unknown;
      try {
        lang = await mod.Language.load(wasm);
      } catch (error) {
        throw new Error(
          `failed to load tree-sitter grammar ${wasm}: ${error instanceof Error ? error.message : String(error)}. ` +
          `The grammar WASM may have been built for a different web-tree-sitter ABI — ` +
          `use a current per-language package (pnpm add tree-sitter-${grammar}) instead of old bundles like tree-sitter-wasms.`,
        );
      }
      this.languages.set(grammar, lang);
      return { lang, grammar };
    }
    throw new Error(
      `tree-sitter grammar not found for ${filePath} (tried: ${grammars.join(', ')}). ` +
      `Install a grammar package, e.g.: pnpm add tree-sitter-${grammars[0]}  ` +
      `(or set REFACTOR_MCP_TREESITTER_GRAMMARS to a directory of .wasm grammars built for web-tree-sitter 0.27).`,
    );
  }

  private async parseFile(filePath: string): Promise<{ root: TsNode; grammar: string; text: string }> {
    const text = readFileSync(filePath, 'utf8');
    const { lang, grammar } = await this.languageFor(filePath);
    const parser = await this.parser();
    parser.setLanguage(lang);
    const tree = parser.parse(text);
    if (!tree) throw new Error(`tree-sitter failed to parse ${filePath}`);
    return { root: tree.rootNode, grammar, text };
  }

  async outline(filePath: string): Promise<unknown> {
    const { root, grammar } = await this.parseFile(filePath);
    const items: Array<Record<string, unknown>> = [];
    const visit = (node: TsNode, depth: number): void => {
      const nameNode = node.childForFieldName?.('name')
        ?? Array.from({ length: Math.min(node.namedChildCount, 4) }, (_, i) => node.namedChild(i))
            .find((c) => c && /identifier|name|simple_identifier/.test(c.type));
      if (DECLARATIONISH.test(node.type) && nameNode) {
        items.push({
          type: node.type,
          name: nameNode.text,
          range: {
            start: { line: node.startPosition.row, character: node.startPosition.column },
            end: { line: node.endPosition.row, character: node.endPosition.column },
          },
          depth,
        });
      }
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child) visit(child, depth + 1);
      }
    };
    visit(root, 0);
    return {
      file: filePath,
      grammar,
      hasError: root.toString().includes('ERROR') || !root.isNamed ? undefined : undefined,
      note: 'Syntactic outline from tree-sitter (not semantic). Use document_symbols for LSP-accurate symbols.',
      symbols: items.slice(0, 500),
      truncated: items.length > 500,
    };
  }

  async nodeAt(filePath: string, position: LspPosition): Promise<unknown> {
    const { root, grammar } = await this.parseFile(filePath);
    // Find deepest named node containing the point (row/column are byte-based
    // in tree-sitter; column is a byte offset, matching UTF-16 only for ASCII).
    let best: TsNode = root;
    const visit = (node: TsNode): void => {
      const s = node.startPosition;
      const e = node.endPosition;
      const afterStart = position.line > s.row || (position.line === s.row && position.character >= s.column);
      const beforeEnd = position.line < e.row || (position.line === e.row && position.character <= e.column);
      if (!afterStart || !beforeEnd) return;
      if (node.isNamed) best = node;
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child) visit(child);
      }
    };
    visit(root);
    const chain: string[] = [];
    let cursor: TsNode | null = best;
    while (cursor) {
      chain.push(cursor.type);
      cursor = cursor.parent;
    }
    const namedChildren: string[] = [];
    for (let i = 0; i < Math.min(best.namedChildCount, 30); i++) {
      const c = best.namedChild(i);
      if (c) namedChildren.push(c.type);
    }
    return {
      file: filePath,
      grammar,
      nodeType: best.type,
      text: best.text.slice(0, 1000),
      truncated: best.text.length > 1000,
      range: {
        start: { line: best.startPosition.row, character: best.startPosition.column },
        end: { line: best.endPosition.row, character: best.endPosition.column },
      },
      ancestors: chain,
      namedChildren,
      note: 'Syntactic node from tree-sitter (byte columns). For semantic info use hover/definition/references.',
    };
  }

  async parseInfo(filePath: string): Promise<unknown> {
    const { root, grammar } = await this.parseFile(filePath);
    const sexp = root.toString();
    return {
      file: filePath,
      grammar,
      rootType: root.type,
      namedChildCount: root.namedChildCount,
      sexpTruncated: sexp.slice(0, 4000),
      truncated: sexp.length > 4000,
    };
  }
}
