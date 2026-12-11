import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { LANGUAGES, languageForFile, languageIdFor } from '../src/languages.js';
import { resolveServer } from '../src/lsp/manager.js';

describe('language registry', () => {
  it('covers many languages', () => {
    expect(LANGUAGES.length).toBeGreaterThanOrEqual(25);
    const ids = LANGUAGES.map((l) => l.id);
    for (const id of ['typescript', 'python', 'go', 'rust', 'cpp', 'java', 'csharp', 'ruby', 'php', 'lua', 'terraform', 'yaml', 'json', 'bash', 'sql', 'zig']) {
      expect(ids).toContain(id);
    }
  });

  it('maps extensions to languageIds (tsx/jsx/scss/jsonc)', () => {
    const ts = languageForFile('a.tsx')!;
    expect(languageIdFor(ts, 'a.tsx')).toBe('typescriptreact');
    expect(languageIdFor(languageForFile('a.jsx')!, 'a.jsx')).toBe('javascriptreact');
    expect(languageIdFor(languageForFile('a.scss')!, 'a.scss')).toBe('scss');
    expect(languageIdFor(languageForFile('main.py')!, 'main.py')).toBe('python');
    expect(languageForFile('a.unknownzz')).toBeUndefined();
    expect(languageForFile('Makefile')).toBeUndefined();
  });

  it('no duplicate extensions across languages', () => {
    const seen = new Set<string>();
    for (const lang of LANGUAGES) {
      for (const ext of lang.extensions) {
        expect(seen.has(ext), `duplicate extension .${ext}`).toBe(false);
        seen.add(ext);
      }
    }
  });
});

describe('server resolution', () => {
  it('env override wins over everything', () => {
    const lang = LANGUAGES.find((l) => l.id === 'go')!;
    const config = loadConfig({});
    const resolved = resolveServer(lang.lsp, config, {
      ...process.env,
      REFACTOR_MCP_LSP_GO_COMMAND: 'my-gopls -mode existing',
    });
    expect(resolved).toMatchObject({ available: true, via: 'override', command: 'my-gopls', args: ['-mode', 'existing'] });
  });

  it('uses npx with the exact bin for npm-provided servers', () => {
    const lang = LANGUAGES.find((l) => l.id === 'typescript')!;
    const resolved = resolveServer(lang.lsp, loadConfig({}), { PATH: '' });
    expect(resolved.available).toBe(true);
    if (resolved.available) {
      expect(resolved.via).toBe('npx');
      expect(resolved.command).toBe('npx');
      expect(resolved.args).toEqual(['-y', '-p', 'typescript-language-server', 'typescript-language-server', '--stdio']);
    }
  });

  it('reports missing binary servers with an install hint when auto-install is off', () => {
    const lang = LANGUAGES.find((l) => l.id === 'rust')!;
    const resolved = resolveServer(lang.lsp, loadConfig({ REFACTOR_MCP_AUTO_INSTALL: '0' }), { PATH: '/definitely/empty' });
    expect(resolved.available).toBe(false);
    if (!resolved.available) expect(resolved.installHint).toContain('rust-analyzer');
  });
});
