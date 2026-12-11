# Projektregeln — refactor-mcp

- Keine Secrets im Repo; Konfiguration läuft nur über Environment-Variablen (Namen sind okay, Werte nie).
- Jede Änderung an Tools die Tool-Tabelle in `README.md` aktualisieren.
- Projekte der `tests/`-Suiten: Unit + Fake-LSP-E2E + MCP-Protokoll-E2E sind Default;
  echte Sprachserver nur hinter `REFACTOR_REAL_LSP=1` (npx-Downloads).
- `pnpm test`, `pnpm run build`, `pnpm pack --dry-run` und `ratchet check` (`ratchet.config.jsonc`, CI: `agent-gates.yml` + Publish) müssen grün sein, bevor abgegeben wird; Commits tragen einen `Verify:`-Footer.
- Paketmanager ist pnpm (`pnpm-lock.yaml`, `packageManager`-Feld in `package.json`) — kein `package-lock.json`, kein npm für Repo-Tooling. Die Laufzeit-Auto-Install der Sprachserver per `npx` bleibt davon unberührt (Endnutzer-Verhalten).
- Schreibende Refactorings kommen ausschließlich aus LSP-Servern (WorkspaceEdits).
  Tree-sitter bleibt lesende Inspektion — keine heuristischen Schreib-Tools auf AST-Basis ergänzen.
- Eine neue Sprache ist ein Eintrag in `src/languages.ts`, kein sprachspezifischer Code in der Engine.
