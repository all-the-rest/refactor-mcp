#!/usr/bin/env node
// Minimal fake LSP server for tests: rename/references/documentSymbol/
// codeAction/executeCommand over in-memory documents it was told about.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const docs = new Map(); // uri -> text
let buffer = Buffer.alloc(0);
let nextId = 1000;
const pending = new Map();

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}
function respond(id, result) {
  send({ jsonrpc: '2.0', id, result: result ?? null });
}

function wordAt(text, pos) {
  const lines = text.split('\n');
  const line = lines[pos.line] ?? '';
  const re = /[A-Za-z_$][A-Za-z0-9_$]*/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    if (pos.character >= m.index && pos.character <= m.index + m[0].length) {
      return { word: m[0], start: { line: pos.line, character: m.index }, end: { line: pos.line, character: m.index + m[0].length } };
    }
  }
  return null;
}

function occurrences(text, word) {
  const out = [];
  const lines = text.split('\n');
  const re = new RegExp(`\\b${word.replace(/[.*+?^${'{}'}()|[\\]\\]/g, '\\$&')}\\b`, 'g');
  lines.forEach((line, li) => {
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(line)) !== null) {
      out.push({ range: { start: { line: li, character: m.index }, end: { line: li, character: m.index + m[0].length } }, newText: null });
    }
  });
  return out;
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === undefined && id !== undefined) {
    const resolve = pending.get(id);
    if (resolve) { pending.delete(id); resolve(msg.result); }
    return;
  }
  if (id === undefined) {
    if (method === 'textDocument/didOpen') docs.set(params.textDocument.uri, params.textDocument.text);
    if (method === 'textDocument/didChange') docs.set(params.textDocument.uri, params.contentChanges[0].text);
    if (method === 'exit') process.exit(0);
    return;
  }
  switch (method) {
    case 'initialize':
      respond(id, { capabilities: { renameProvider: { prepareSupport: true }, referencesProvider: true, definitionProvider: true, codeActionProvider: true, documentSymbolProvider: true } });
      return;
    case 'shutdown':
      respond(id, null);
      return;
    case 'textDocument/prepareRename': {
      const text = docs.get(params.textDocument.uri) ?? '';
      const w = wordAt(text, params.position);
      respond(id, w ? { range: { start: w.start, end: w.end }, placeholder: w.word } : null);
      return;
    }
    case 'textDocument/rename': {
      const changes = {};
      for (const [uri, text] of docs) {
        const w = wordAt(text, params.position) || wordAt(docs.get(params.textDocument.uri) ?? '', params.position);
        if (!w) continue;
        // Only rename in every open doc if the word occurs there and this is the target doc's word.
        const targetWord = wordAt(docs.get(params.textDocument.uri) ?? '', params.position);
        if (!targetWord) break;
        const edits = occurrences(text, targetWord.word).map((o) => ({ range: o.range, newText: params.newName }));
        if (edits.length) changes[uri] = edits;
      }
      respond(id, { changes });
      return;
    }
    case 'textDocument/references': {
      const text = docs.get(params.textDocument.uri) ?? '';
      const w = wordAt(text, params.position);
      respond(id, w ? occurrences(text, w.word).map((o) => ({ uri: params.textDocument.uri, range: o.range })) : []);
      return;
    }
    case 'textDocument/documentSymbol': {
      const text = docs.get(params.textDocument.uri) ?? '';
      const symbols = [];
      const lines = text.split('\n');
      lines.forEach((line, li) => {
        const m = /function\s+([A-Za-z_$][\w$]*)/.exec(line) || /const\s+([A-Za-z_$][\w$]*)/.exec(line);
        if (m) {
          symbols.push({
            name: m[1], kind: 12,
            range: { start: { line: li, character: 0 }, end: { line: li, character: line.length } },
            selectionRange: { start: { line: li, character: m.index }, end: { line: li, character: m.index + m[1].length } },
            children: [],
          });
        }
      });
      respond(id, symbols);
      return;
    }
    case 'textDocument/codeAction': {
      respond(id, [
        {
          title: 'Extract to variable',
          kind: 'refactor.extract',
          edit: {
            changes: {
              [params.textDocument.uri]: [{
                range: params.range,
                newText: 'extractedValue',
              }],
            },
          },
        },
        {
          title: 'Inline variable',
          kind: 'refactor.inline',
          command: { title: 'Inline variable', command: 'fake.inline', arguments: [params.textDocument.uri] },
        },
      ]);
      return;
    }
    case 'workspace/executeCommand': {
      const [uri] = params.arguments ?? [];
      const text = docs.get(uri) ?? readFileSync(fileURLToPath(uri), 'utf8');
      const lines = text.split('\n');
      const li = lines.findIndex((l) => l.includes('FAKE_INLINE_TARGET'));
      if (li >= 0) {
        const character = lines[li].indexOf('FAKE_INLINE_TARGET');
        const edit = {
          changes: {
            [uri]: [{
              range: { start: { line: li, character }, end: { line: li, character: 'FAKE_INLINE_TARGET'.length + character } },
              newText: 'inlined',
            }],
          },
        };
        await request('workspace/applyEdit', { edit });
      }
      respond(id, null);
      return;
    }
    default:
      respond(id, null);
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString('ascii');
    const len = Number(/Content-Length:\s*(\d+)/i.exec(header)[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + len) return;
    const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
    buffer = buffer.subarray(bodyStart + len);
    void handle(JSON.parse(body));
  }
});
