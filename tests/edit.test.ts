import { describe, expect, it } from 'vitest';
import {
  applyTextEdits,
  normalizeWorkspaceEdit,
  offsetAt,
  positionAt,
  summarizeChange,
  type LspTextEdit,
} from '../src/edit.js';

describe('position <-> offset', () => {
  it('round-trips across LF, CRLF and unicode', () => {
    const text = 'ab\r\ncd\né😀x\nlast';
    for (const offset of [0, 1, 4, 6, 7, 9, 11, 12]) {
      const pos = positionAt(text, offset);
      expect(offsetAt(text, pos)).toBe(offset);
    }
    expect(positionAt(text, 6)).toEqual({ line: 1, character: 2 });
    expect(positionAt(text, 4)).toEqual({ line: 1, character: 0 });
  });

  it('rejects out-of-range positions', () => {
    expect(() => offsetAt('a\nb', { line: 5, character: 0 })).toThrow(/out of range/);
    expect(() => offsetAt('a\nb', { line: 0, character: 9 })).toThrow(/out of range/);
  });
});

describe('applyTextEdits', () => {
  const edit = (sl: number, sc: number, el: number, ec: number, newText: string): LspTextEdit => ({
    range: { start: { line: sl, character: sc }, end: { line: el, character: ec } },
    newText,
  });

  it('applies back-to-front so multiple edits do not shift each other', () => {
    const text = 'foo = foo + foo;\n';
    const result = applyTextEdits(text, [edit(0, 0, 0, 3, 'bar'), edit(0, 6, 0, 9, 'bar'), edit(0, 12, 0, 15, 'bar')]);
    expect(result).toBe('bar = bar + bar;\n');
  });

  it('preserves array order for insertions at the same position', () => {
    expect(applyTextEdits('base', [edit(0, 0, 0, 0, 'A'), edit(0, 0, 0, 0, 'B')])).toBe('ABbase');
    expect(applyTextEdits('base', [edit(0, 0, 0, 0, 'A'), edit(0, 0, 0, 0, 'B'), edit(0, 0, 0, 1, 'X')])).toBe('ABXase');
  });

  it('rejects overlapping edits', () => {
    const text = 'abcdef';
    expect(() => applyTextEdits(text, [edit(0, 0, 0, 4, 'x'), edit(0, 2, 0, 5, 'y')])).toThrow(/overlapping/);
  });

  it('supports insertions and deletions', () => {
    expect(applyTextEdits('ab', [edit(0, 1, 0, 1, 'X')])).toBe('aXb');
    expect(applyTextEdits('aXYb', [edit(0, 1, 0, 3, '')])).toBe('ab');
  });
});

describe('normalizeWorkspaceEdit', () => {
  it('merges changes and documentChanges, reports file ops', () => {
    const uri = 'file:///tmp/x.ts';
    const edit = {
      changes: { [uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'y' }] },
      documentChanges: [
        { textDocument: { uri, version: 2 }, edits: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } }, newText: 'z' }] },
        { kind: 'rename', oldUri: uri, newUri: uri },
      ],
    };
    // /tmp/x.ts need not exist: realPath falls back to the input path.
    const normalized = normalizeWorkspaceEdit(edit);
    expect(normalized.byFile.size).toBe(1);
    const edits = [...normalized.byFile.values()][0];
    expect(edits).toHaveLength(2);
    expect(normalized.skippedFileOps).toEqual(['rename']);
  });
});

describe('summarizeChange', () => {
  it('produces a +/- diff with context', () => {
    const before = 'a\nb\nc\nd\ne';
    const after = 'a\nb\nX\nd\ne';
    const summary = summarizeChange('f.ts', before, after, 1);
    expect(summary.addedLines).toBe(1);
    expect(summary.removedLines).toBe(1);
    expect(summary.diff).toContain('-c');
    expect(summary.diff).toContain('+X');
    expect(summary.diff).toContain(' a');
  });
});
