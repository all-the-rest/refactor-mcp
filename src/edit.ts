// Text-edit arithmetic and WorkspaceEdit application.
//
// LSP positions are {line (0-based), character} where character counts
// UTF-16 code units — exactly how JS string indices count, so no
// encoding conversion is needed for JS/TS sources. (Servers configured
// with UTF-8 position encoding are not negotiated; see lsp/client.ts.)

import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

export interface LspTextDocumentEdit {
  textDocument: { uri: string; version?: number | null };
  edits: LspTextEdit[];
}

export type LspWorkspaceEdit =
  | {
      changes?: Record<string, LspTextEdit[]>;
      documentChanges?: Array<LspTextDocumentEdit | { kind: string; [k: string]: unknown }>;
    }
  | undefined
  | null;

export function pathToUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

export function uriToPath(uri: string): string {
  if (uri.startsWith('file://')) return fileURLToPath(uri);
  return uri;
}

export function realPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      starts.push(i + 1);
    } else if (ch === '\n') {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetAt(text: string, pos: LspPosition): number {
  const starts = lineStarts(text);
  if (pos.line < 0 || pos.line >= starts.length) {
    throw new Error(`line ${pos.line} out of range (file has ${starts.length} lines)`);
  }
  const start = starts[pos.line];
  const maxChar =
    (pos.line + 1 < starts.length ? starts[pos.line + 1] : text.length + 1) - start;
  if (pos.character < 0 || pos.character > maxChar) {
    throw new Error(`character ${pos.character} out of range on line ${pos.line} (max ${maxChar})`);
  }
  return start + pos.character;
}

export function positionAt(text: string, offset: number): LspPosition {
  const starts = lineStarts(text);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - starts[lo] };
}

export function applyTextEdits(text: string, edits: LspTextEdit[]): string {
  const withOffsets = edits.map((edit, index) => ({
    index,
    start: offsetAt(text, edit.range.start),
    end: offsetAt(text, edit.range.end),
    newText: edit.newText,
  }));
  // Back-to-front so earlier offsets stay valid; reject overlaps.
  withOffsets.sort((a, b) => b.start - a.start || b.end - a.end || b.index - a.index);
  let result = text;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const e of withOffsets) {
    if (e.end > lastStart) throw new Error('overlapping text edits returned by language server');
    result = result.slice(0, e.start) + e.newText + result.slice(e.end);
    lastStart = e.start;
  }
  return result;
}

export interface NormalizedWorkspaceEdit {
  /** absolute file paths -> edits */
  byFile: Map<string, LspTextEdit[]>;
  /** Workspace file operations (create/rename/delete) we do not perform. */
  skippedFileOps: string[];
}

export function normalizeWorkspaceEdit(edit: LspWorkspaceEdit): NormalizedWorkspaceEdit {
  const byFile = new Map<string, LspTextEdit[]>();
  const skippedFileOps: string[] = [];
  if (!edit) return { byFile, skippedFileOps };

  const push = (uri: string, edits: LspTextEdit[]) => {
    if (!edits.length) return;
    const path = realPath(uriToPath(uri));
    const existing = byFile.get(path) ?? [];
    byFile.set(path, [...existing, ...edits]);
  };

  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) push(uri, edits);
  }
  if (Array.isArray(edit.documentChanges)) {
    for (const item of edit.documentChanges) {
      const docEdit = item as Partial<LspTextDocumentEdit>;
      if (docEdit.textDocument && Array.isArray(docEdit.edits)) {
        push(docEdit.textDocument.uri, docEdit.edits);
      } else if ('kind' in item) {
        skippedFileOps.push(String((item as { kind: unknown }).kind));
      }
    }
  }
  return { byFile, skippedFileOps };
}

export interface FileChangeSummary {
  file: string;
  edits: number;
  addedLines: number;
  removedLines: number;
  diff: string;
}

/** Small LCS-based unified diff for reporting; falls back to stats for huge files. */
export function summarizeChange(file: string, before: string, after: string, editCount: number): FileChangeSummary {
  const a = before.split(/\r\n|\r|\n/);
  const b = after.split(/\r\n|\r|\n/);
  if (a.length > 800 || b.length > 800) {
    return {
      file,
      edits: editCount,
      addedLines: Math.max(0, b.length - a.length),
      removedLines: Math.max(0, a.length - b.length),
      diff: '(large file — diff omitted, line counts only)',
    };
  }
  // LCS table
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  type Op = { kind: ' ' | '-' | '+'; text: string; aLine: number; bLine: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: ' ', text: a[i], aLine: i + 1, bLine: j + 1 });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: '-', text: a[i], aLine: i + 1, bLine: j + 1 });
      removed++; i++;
    } else {
      ops.push({ kind: '+', text: b[j], aLine: i + 1, bLine: j + 1 });
      added++; j++;
    }
  }
  while (i < a.length) { ops.push({ kind: '-', text: a[i], aLine: i + 1, bLine: j + 1 }); removed++; i++; }
  while (j < b.length) { ops.push({ kind: '+', text: b[j], aLine: i + 1, bLine: j + 1 }); added++; j++; }

  const context = 2;
  const changedIdx = ops.map((o, idx) => (o.kind !== ' ' ? idx : -1)).filter((x) => x >= 0);
  if (!changedIdx.length) return { file, edits: editCount, addedLines: added, removedLines: removed, diff: '' };
  const keep = new Set<number>();
  for (const c of changedIdx) {
    for (let k = Math.max(0, c - context); k <= Math.min(ops.length - 1, c + context); k++) keep.add(k);
  }
  const lines: string[] = [`--- ${file}`, `+++ ${file}`];
  let lastKept = -2;
  for (let idx = 0; idx < ops.length; idx++) {
    if (!keep.has(idx)) continue;
    if (idx > lastKept + 1) lines.push('@@ ... @@');
    const op = ops[idx];
    lines.push(`${op.kind}${op.text}`);
    lastKept = idx;
  }
  return { file, edits: editCount, addedLines: added, removedLines: removed, diff: lines.join('\n') };
}
