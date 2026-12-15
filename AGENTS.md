# Projektregeln — refactor-mcp

- Konfiguration nur per Umgebungsvariablen. Keine Secrets im Repo: Namen ja, Werte nie.
- Refactorings dürfen nur WorkspaceEdits eines LSP-Servers anwenden. Tree-sitter bleibt lesende Inspektion; keine heuristischen AST-basierten Refactoring-Schreibtools.
- Neue Sprachen in `src/languages.ts` registrieren, nicht in der Engine implementieren.
- Bei Tool-Änderungen die Tabelle in `README.md` aktualisieren.
- Repo: pnpm laut `package.json#packageManager` und `pnpm-lock.yaml`, kein npm oder `package-lock.json`. Sprachserver dürfen zur Laufzeit weiterhin per `npx` installiert werden.
- `tests/`: Unit, Fake-LSP-E2E und MCP-Protokoll-E2E standardmäßig; echte Sprachserver nur mit `REFACTOR_REAL_LSP=1` (npx-Downloads).
- Vor Abgabe: `pnpm test`, `pnpm run build`, `pnpm pack --dry-run` und `ratchet check` grün (`ratchet.config.jsonc`, CI: `agent-gates.yml` + Publish). Commits mit `Verify:`-Footer.
