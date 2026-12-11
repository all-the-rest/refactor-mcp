// Refactoring service: every write is produced by a real language server
// (rename / codeAction / formatting) and then applied as a WorkspaceEdit.
// Tree-sitter is used only for read-only AST inspection (tree-sitter.ts).

import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import type { RefactorConfig } from './config.js';
import {
  applyTextEdits,
  normalizeWorkspaceEdit,
  pathToUri,
  realPath,
  summarizeChange,
  uriToPath,
  type FileChangeSummary,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type LspWorkspaceEdit,
} from './edit.js';
import {
  LANGUAGES,
  languageForFile,
  type LanguageDef,
} from './languages.js';
import { LspManager } from './lsp/manager.js';
import { TreeSitterInspector } from './tree-sitter.js';

export interface PositionArg {
  position?: LspPosition;
  symbolName?: string;
}

interface CodeActionLike {
  title?: string;
  kind?: string;
  isPreferred?: boolean;
  edit?: LspWorkspaceEdit;
  command?: { title?: string; command: string; arguments?: unknown[] } | string;
}

export class RefactorService {
  readonly manager: LspManager;
  private readonly treeSitter: TreeSitterInspector;

  constructor(private readonly config: RefactorConfig) {
    this.manager = new LspManager(config);
    this.treeSitter = new TreeSitterInspector(config);
    this.manager.workspaceEditApplier = async (edit) => {
      const result = await this.applyWorkspaceEdit(edit, false);
      return { applied: result.applied, files: result.changes.map((c) => c.file) };
    };
  }

  async close(): Promise<void> {
    await this.manager.shutdownAll();
  }

  // ---------- validation / lookup ----------

  resolveFile(filePath: string): string {
    const abs = isAbsolute(filePath) ? filePath : resolve(process.cwd(), filePath);
    const real = realPath(abs);
    if (this.config.allowedRoots.length) {
      const ok = this.config.allowedRoots.some((root) => {
        const r = realPath(resolve(root));
        return real === r || real.startsWith(r + sep);
      });
      if (!ok) {
        throw new Error(`file ${real} is outside the allowed roots (${this.config.allowedRoots.join(', ')})`);
      }
    }
    return real;
  }

  languageFor(filePath: string): LanguageDef {
    const lang = languageForFile(filePath);
    if (!lang) {
      const dot = filePath.lastIndexOf('.');
      const ext = dot >= 0 ? filePath.slice(dot + 1) : '(none)';
      throw new Error(
        `unsupported file extension ".${ext}" (${filePath}). ` +
        `Supported: ${LANGUAGES.flatMap((l) => l.extensions).sort().join(', ')}. ` +
        `Add a language by extending src/languages.ts.`,
      );
    }
    return lang;
  }

  private assertReadable(file: string): void {
    try {
      readFileSync(file, 'utf8');
    } catch {
      throw new Error(`cannot read file: ${file}`);
    }
  }

  // ---------- applying edits (direct write unless dryRun) ----------

  async applyWorkspaceEdit(
    edit: LspWorkspaceEdit,
    dryRun: boolean,
  ): Promise<{ applied: boolean; dryRun: boolean; changes: FileChangeSummary[]; skippedFileOps: string[] }> {
    const { byFile, skippedFileOps } = normalizeWorkspaceEdit(edit);
    const changes: FileChangeSummary[] = [];
    for (const [file, edits] of byFile) {
      this.resolveFile(file); // allowed-roots enforcement for server-suggested files too
      let before: string;
      try {
        before = readFileSync(file, 'utf8');
      } catch {
        throw new Error(`language server proposed edits for a file that cannot be read: ${file}`);
      }
      const after = applyTextEdits(before, edits);
      changes.push(summarizeChange(file, before, after, edits.length));
      if (!dryRun && after !== before) {
        writeFileSync(file, after, 'utf8');
        this.manager.syncAfterWrite(file, after);
      }
    }
    if (skippedFileOps.length) {
      changes.push({
        file: '(workspace file operations)',
        edits: 0,
        addedLines: 0,
        removedLines: 0,
        diff: `the language server also requested file operations (${skippedFileOps.join(', ')}) which refactor-mcp does not perform`,
      });
    }
    return { applied: !dryRun, dryRun, changes, skippedFileOps };
  }

  // ---------- discovery ----------

  listLanguages(): unknown {
    return {
      languages: LANGUAGES.map((lang) => {
        const availability = this.manager.availability(lang);
        return {
          id: lang.id,
          extensions: lang.extensions.map((e) => `.${e}`),
          languageId: lang.defaultLanguageId,
          server: lang.lsp.displayName,
          serverAvailable: availability.available,
          via: availability.available ? availability.via : undefined,
          command: availability.available ? availability.command : undefined,
          installHint: availability.available ? undefined : availability.installHint,
          treeSitterGrammars: lang.treeSitterGrammars ?? [],
        };
      }),
      autoInstall: this.config.autoInstall,
      note: 'Refactorings require a language server (column "serverAvailable"). With auto-install on, npm-provided servers are fetched via npx on first use.',
    };
  }

  async serverStatus(filePath?: string): Promise<unknown> {
    if (!filePath) {
      return { servers: this.listLanguages() };
    }
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const availability = this.manager.availability(lang);
    if (!availability.available) {
      return { file, language: lang.id, server: lang.lsp.displayName, available: false, installHint: availability.installHint };
    }
    const session = await this.manager.sessionFor(lang, file);
    const text = await this.manager.ensureOpen(session, file, lang);
    void text;
    return {
      file,
      language: lang.id,
      server: lang.lsp.displayName,
      available: true,
      via: availability.via,
      command: availability.command,
      projectRoot: session.root,
      openDocuments: session.docs.size,
      diagnostics: this.manager.getDiagnostics(file),
    };
  }

  // ---------- position resolution ----------

  private async resolvePosition(file: string, args: PositionArg): Promise<LspPosition> {
    if (args.position) return args.position;
    if (args.symbolName) {
      const symbols = await this.documentSymbols(file);
      const flat: Array<{ name: string; range: LspRange }> = [];
      const visit = (nodes: Array<Record<string, unknown>>): void => {
        for (const n of nodes) {
          const name = n.name as string;
          const range = (n.range ?? (n.location as { range?: LspRange } | undefined)?.range) as LspRange | undefined;
          if (name && range) flat.push({ name, range });
          const children = n.children as Array<Record<string, unknown>> | undefined;
          if (children) visit(children);
        }
      };
      visit((symbols as { symbols?: Array<Record<string, unknown>> }).symbols ?? []);
      const exact = flat.find((s) => s.name === args.symbolName);
      const partial = exact ?? flat.find((s) => s.name.endsWith(`.${args.symbolName}`) || s.name.includes(args.symbolName ?? ''));
      if (partial) return partial.range.start;
      throw new Error(
        `symbol "${args.symbolName}" not found in ${file}. ` +
        `Symbols in file: ${flat.slice(0, 30).map((s) => s.name).join(', ') || '(none — try document_symbols / position)'}`,
      );
    }
    throw new Error('either position {line, character} or symbolName is required');
  }

  private wrapRange(position: LspPosition): LspRange {
    return { start: position, end: position };
  }

  // ---------- semantic queries ----------

  async documentSymbols(filePath: string): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const raw = await this.manager.request<unknown[]>(lang, file, 'textDocument/documentSymbol', (uri) => ({ textDocument: { uri } }));
    return { file, language: lang.id, symbols: raw ?? [] };
  }

  async workspaceSymbols(filePath: string, query: string): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    // workspace/symbol is only routed by root; use the document's server.
    const session = await this.manager.sessionFor(lang, file);
    await this.manager.ensureOpen(session, file, lang);
    const result = await session.conn.request('workspace/symbol', { query });
    return { file, language: lang.id, query, symbols: result ?? [] };
  }

  async hover(filePath: string, args: PositionArg): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const position = await this.resolvePosition(file, args);
    const result = await this.manager.request(lang, file, 'textDocument/hover', (uri) => ({
      textDocument: { uri },
      position,
    }));
    return { file, language: lang.id, position, hover: result ?? null };
  }

  async references(filePath: string, args: PositionArg & { includeDeclaration?: boolean }): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const position = await this.resolvePosition(file, args);
    const locations = await this.manager.request<unknown[]>(lang, file, 'textDocument/references', (uri) => ({
      textDocument: { uri },
      position,
      context: { includeDeclaration: args.includeDeclaration ?? true },
    }));
    return {
      file,
      language: lang.id,
      position,
      count: Array.isArray(locations) ? locations.length : 0,
      references: (locations ?? []).map((loc) => {
        const l = loc as { uri?: string; range?: LspRange; targetUri?: string; targetRange?: LspRange; targetSelectionRange?: LspRange };
        return {
          file: l.uri ? uriToPath(l.uri) : l.targetUri ? uriToPath(l.targetUri) : undefined,
          range: l.range ?? l.targetSelectionRange ?? l.targetRange,
        };
      }),
    };
  }

  async definition(
    filePath: string,
    args: PositionArg & { kind?: 'definition' | 'typeDefinition' | 'implementation' | 'declaration' },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const position = await this.resolvePosition(file, args);
    const method = `textDocument/${args.kind ?? 'definition'}`;
    const result = await this.manager.request<unknown>(lang, file, method, (uri) => ({
      textDocument: { uri },
      position,
    }));
    const normalize = (loc: unknown): unknown => {
      if (!loc || typeof loc !== 'object') return loc;
      const l = loc as Record<string, unknown>;
      if (typeof l.uri === 'string') return { file: uriToPath(l.uri), range: l.range };
      if (typeof l.targetUri === 'string') {
        return { file: uriToPath(l.targetUri), range: l.targetSelectionRange ?? l.targetRange, targetRange: l.targetRange };
      }
      return loc;
    };
    const list = Array.isArray(result) ? result.map(normalize) : result ? [normalize(result)] : [];
    return { file, language: lang.id, position, kind: args.kind ?? 'definition', count: list.length, locations: list };
  }

  async diagnostics(filePath: string, waitMs = 3000): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const session = await this.manager.sessionFor(lang, file);
    await this.manager.ensureOpen(session, file, lang);
    const deadline = Date.now() + Math.min(waitMs, 10000);
    let diags = this.manager.getDiagnostics(file);
    while (!diags.length && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      diags = this.manager.getDiagnostics(file);
    }
    return {
      file,
      language: lang.id,
      count: diags.length,
      diagnostics: diags,
      note: diags.length ? undefined : 'No diagnostics received from the server (empty means clean OR not yet published — some servers only publish after edits).',
    };
  }

  // ---------- rename (semantic, workspace-wide) ----------

  async rename(
    filePath: string,
    args: PositionArg & { newName: string; dryRun?: boolean },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const position = await this.resolvePosition(file, args);

    let prepareWarning: string | undefined;
    let prepareResult: unknown;
    try {
      prepareResult = await this.manager.request(lang, file, 'textDocument/prepareRename', (uri) => ({
        textDocument: { uri },
        position,
      }));
    } catch (error) {
      prepareWarning = `prepareRename: ${error instanceof Error ? error.message : String(error)} (continuing — rename result is authoritative)`;
    }

    this.manager.serverAppliedEdits = [];
    const edit = await this.manager.request<LspWorkspaceEdit>(lang, file, 'textDocument/rename', (uri) => ({
      textDocument: { uri },
      position,
      newName: args.newName,
    }));
    if (!edit || (!edit.changes && !edit.documentChanges)) {
      throw new Error(
        `language server (${lang.lsp.displayName}) returned no rename edits for the symbol at ${JSON.stringify(position)} in ${file}. ` +
        `Check the position with document_symbols/references first.` +
        (prepareWarning ? ` ${prepareWarning}` : ''),
      );
    }
    const result = await this.applyWorkspaceEdit(edit, args.dryRun ?? false);
    return {
      renamedTo: args.newName,
      file,
      language: lang.id,
      position,
      prepareResult: prepareResult ?? undefined,
      prepareWarning,
      ...result,
      serverInitiated: this.manager.serverAppliedEdits,
    };
  }

  // ---------- code actions / refactorings ----------

  private async fetchCodeActions(
    file: string,
    lang: LanguageDef,
    range: LspRange,
    kind?: string,
  ): Promise<CodeActionLike[]> {
    const raw = await this.manager.request<unknown>(lang, file, 'textDocument/codeAction', (uri) => ({
      textDocument: { uri },
      range,
      context: {
        diagnostics: this.manager.getDiagnostics(file),
        ...(kind ? { only: [kind] } : {}),
        triggerKind: 1,
      },
    }));
    if (!Array.isArray(raw)) return [];
    return raw.filter((a): a is CodeActionLike => !!a && typeof a === 'object');
  }

  private summarizeActions(actions: CodeActionLike[]): unknown[] {
    return actions.map((a, index) => {
      const command = typeof a.command === 'string' ? { command: a.command } : a.command;
      return {
        index,
        title: a.title,
        kind: a.kind,
        isPreferred: a.isPreferred ?? false,
        hasEdit: !!a.edit,
        command: command?.command,
        commandTitle: command?.title,
      };
    });
  }

  async listCodeActions(
    filePath: string,
    args: { position?: LspPosition; range?: LspRange; kind?: string },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const range = args.range ?? (args.position ? this.wrapRange(args.position) : undefined);
    if (!range) throw new Error('either position or range is required');
    const actions = await this.fetchCodeActions(file, lang, range, args.kind);
    return {
      file,
      language: lang.id,
      range,
      count: actions.length,
      actions: this.summarizeActions(actions),
      note: actions.length ? undefined : 'No code actions at this range. Refactorings (extract/inline) usually need the selection to cover the expression/statement to extract.',
    };
  }

  private selectAction(
    actions: CodeActionLike[],
    selection: { actionIndex?: number; actionTitle?: string; actionKind?: string; titleContains?: string },
  ): { action: CodeActionLike; index: number } {
    const fail = (why: string): never => {
      throw new Error(
        `${why}. Available actions: ${actions.map((a, i) => `#${i} "${a.title}" (${a.kind ?? 'no kind'})`).join('; ') || '(none)'}`,
      );
    };
    if (selection.actionIndex !== undefined) {
      const action = actions[selection.actionIndex];
      if (!action) fail(`actionIndex ${selection.actionIndex} out of range`);
      return { action, index: selection.actionIndex };
    }
    if (selection.actionTitle) {
      const index = actions.findIndex((a) => a.title === selection.actionTitle);
      if (index < 0) fail(`no action titled "${selection.actionTitle}"`);
      return { action: actions[index], index };
    }
    if (selection.actionKind) {
      const index = actions.findIndex((a) => a.kind === selection.actionKind);
      if (index < 0) fail(`no action with kind "${selection.actionKind}"`);
      return { action: actions[index], index };
    }
    if (selection.titleContains) {
      const needle = selection.titleContains.toLowerCase();
      const index = actions.findIndex((a) => (a.title ?? '').toLowerCase().includes(needle));
      if (index < 0) fail(`no action title containing "${selection.titleContains}"`);
      return { action: actions[index], index };
    }
    return fail('no selector given (actionIndex | actionTitle | actionKind | titleContains)');
  }

  async applyCodeAction(
    filePath: string,
    args: {
      position?: LspPosition;
      range?: LspRange;
      kind?: string;
      actionIndex?: number;
      actionTitle?: string;
      actionKind?: string;
      titleContains?: string;
      dryRun?: boolean;
    },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const range = args.range ?? (args.position ? this.wrapRange(args.position) : undefined);
    if (!range) throw new Error('either position or range is required');

    const actions = await this.fetchCodeActions(file, lang, range, args.kind);
    if (!actions.length) {
      throw new Error(
        `language server (${lang.lsp.displayName}) offered no code actions at ${JSON.stringify(range)} in ${file}. ` +
        `Use list_code_actions first; extract/inline usually need a range covering the target expression.`,
      );
    }
    const { action, index } = this.selectAction(actions, args);

    const dryRun = args.dryRun ?? false;
    const command = typeof action.command === 'string' ? { command: action.command } : action.command;
    if (dryRun && command && !action.edit) {
      throw new Error(
        `dryRun is not supported for command-based action "${action.title}" (its effect is computed by the server during execution). ` +
        `Run with dryRun=false to apply it, or pick an edit-based action.`,
      );
    }

    const changes: FileChangeSummary[] = [];
    let skippedFileOps: string[] = [];
    if (action.edit) {
      const r = await this.applyWorkspaceEdit(action.edit, dryRun);
      changes.push(...r.changes);
      skippedFileOps = r.skippedFileOps;
    }

    let commandResult: unknown;
    if (command && !dryRun) {
      this.manager.serverAppliedEdits = [];
      const session = await this.manager.sessionFor(lang, file);
      await this.manager.ensureOpen(session, file, lang);
      commandResult = await session.conn.request('workspace/executeCommand', {
        command: command.command,
        arguments: command.arguments ?? [],
      });
      // Servers may have sent workspace/applyEdit during execution; those
      // writes already happened through workspaceEditApplier. Surface them:
      for (const applied of this.manager.serverAppliedEdits) {
        changes.push({
          file: applied.files.join(', '),
          edits: applied.files.length,
          addedLines: 0,
          removedLines: 0,
          diff: '(applied by the language server via workspace/applyEdit during command execution)',
        });
      }
    }

    return {
      appliedAction: { index, title: action.title, kind: action.kind },
      file,
      language: lang.id,
      applied: !dryRun,
      dryRun,
      changes,
      skippedFileOps,
      commandResult: commandResult ?? undefined,
      serverInitiated: this.manager.serverAppliedEdits,
    };
  }

  /** Convenience wrappers: find the matching refactor.* action and apply it. */
  private async applyRefactorByPattern(
    filePath: string,
    args: { position?: LspPosition; range?: LspRange; titleContains?: string; dryRun?: boolean },
    kindPrefixes: string[],
    titlePatterns: RegExp[],
    label: string,
    preferredSubstrings: string[] = [],
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    const lang = this.languageFor(file);
    const range = args.range ?? (args.position ? this.wrapRange(args.position) : undefined);
    if (!range) throw new Error('either position or range is required');
    const actions = await this.fetchCodeActions(file, lang, range);
    const matches = actions.map((a, i) => ({ a, i })).filter(({ a }) =>
      kindPrefixes.some((k) => (a.kind ?? '').startsWith(k)) ||
      titlePatterns.some((re) => re.test(a.title ?? '')),
    );
    // Ranking, not hard filtering: an explicit titleContains wins, then the
    // caller's preferred substrings (e.g. TS says "Extract to constant" at
    // module scope where other servers say "variable"), then the server's
    // own isPreferred flag, then the first match.
    const bySubstring = (needle: string) =>
      matches.find(({ a }) => (a.title ?? '').toLowerCase().includes(needle.toLowerCase()));
    const preferred =
      (args.titleContains ? bySubstring(args.titleContains) : undefined) ??
      preferredSubstrings.map(bySubstring).find((m) => m !== undefined) ??
      matches.find(({ a }) => a.isPreferred) ??
      matches[0];
    if (!preferred) {
      throw new Error(
        `no ${label} action offered by ${lang.lsp.displayName} at ${JSON.stringify(range)} in ${file}. ` +
        `Available: ${actions.map((a) => `"${a.title}" (${a.kind ?? '?'})`).join('; ') || '(none)'}. ` +
        `Extract/inline need a range covering the expression/statement to act on.`,
      );
    }
    return this.applyCodeAction(filePath, {
      range,
      actionIndex: preferred.i,
      dryRun: args.dryRun,
    });
  }

  async extractVariable(args: { filePath: string; position?: LspPosition; range?: LspRange; titleContains?: string; dryRun?: boolean }): Promise<unknown> {
    return this.applyRefactorByPattern(
      args.filePath, args, ['refactor.extract'],
      [/extract/i, /variable/i, /constant/i, /introduce/i],
      'extract-variable',
      ['variable', 'constant'],
    );
  }

  async extractFunction(args: { filePath: string; position?: LspPosition; range?: LspRange; titleContains?: string; dryRun?: boolean }): Promise<unknown> {
    return this.applyRefactorByPattern(
      args.filePath, args, ['refactor.extract'],
      [/extract/i, /method/i, /function/i],
      'extract-function/method',
      ['function', 'method'],
    );
  }

  async inlineVariable(args: { filePath: string; position?: LspPosition; range?: LspRange; titleContains?: string; dryRun?: boolean }): Promise<unknown> {
    return this.applyRefactorByPattern(
      args.filePath, args, ['refactor.inline'],
      [/inline/i],
      'inline-variable',
    );
  }

  // ---------- formatting ----------

  async formatDocument(
    filePath: string,
    args: { range?: LspRange; tabSize?: number; insertSpaces?: boolean; dryRun?: boolean },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const options = { tabSize: args.tabSize ?? 4, insertSpaces: args.insertSpaces ?? true };
    const edits = args.range
      ? await this.manager.request<unknown[]>(lang, file, 'textDocument/rangeFormatting', (uri) => ({
          textDocument: { uri }, range: args.range, options,
        }))
      : await this.manager.request<unknown[]>(lang, file, 'textDocument/formatting', (uri) => ({
          textDocument: { uri }, options,
        }));
    const edit = { changes: { [pathToUri(file)]: (edits ?? []) as LspTextEdit[] } };
    if (!Array.isArray(edits) || !edits.length) {
      return { file, language: lang.id, applied: false, dryRun: args.dryRun ?? false, changes: [], note: 'language server returned no formatting edits (already formatted or formatter unavailable)' };
    }
    const result = await this.applyWorkspaceEdit(edit, args.dryRun ?? false);
    return { file, language: lang.id, ...result };
  }

  // ---------- generic escape hatch ----------

  async lspRequest(
    filePath: string,
    args: { method: string; params?: unknown; applyIfWorkspaceEdit?: boolean; dryRun?: boolean },
  ): Promise<unknown> {
    const file = this.resolveFile(filePath);
    this.assertReadable(file);
    const lang = this.languageFor(file);
    const session = await this.manager.sessionFor(lang, file);
    await this.manager.ensureOpen(session, file, lang);
    const uri = pathToUri(file);
    const substitute = (value: unknown): unknown => {
      if (typeof value === 'string') return value.split('$URI').join(uri);
      if (Array.isArray(value)) return value.map(substitute);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, substitute(v)]));
      }
      return value;
    };
    const params = args.params === undefined ? { textDocument: { uri } } : substitute(args.params);
    this.manager.serverAppliedEdits = [];
    const result = await session.conn.request(args.method, params);
    let applied: unknown;
    if (args.applyIfWorkspaceEdit && result && typeof result === 'object') {
      const r = result as { changes?: unknown; documentChanges?: unknown };
      if (r.changes || r.documentChanges) {
        applied = await this.applyWorkspaceEdit(result as LspWorkspaceEdit, args.dryRun ?? false);
      }
    }
    return {
      file,
      language: lang.id,
      method: args.method,
      result: result ?? null,
      appliedIfWorkspaceEdit: applied,
      serverInitiated: this.manager.serverAppliedEdits,
    };
  }

  // ---------- tree-sitter AST inspection (read-only) ----------

  async astParse(filePath: string): Promise<unknown> {
    return this.treeSitter.parseInfo(this.resolveFile(filePath));
  }

  async astOutline(filePath: string): Promise<unknown> {
    return this.treeSitter.outline(this.resolveFile(filePath));
  }

  async astNodeAt(filePath: string, position: LspPosition): Promise<unknown> {
    return this.treeSitter.nodeAt(this.resolveFile(filePath), position);
  }
}
