# refactor-mcp

stdio-**MCP-Server für semantische Refactorings über echte Language Server (LSP)** — plus
rein lesende Tree-sitter-AST-Inspektion. TypeScript/Node, keine nativen Builds.

## Das Prinzip (wichtig)

Es gibt zwei Wege zu „Refactoring ermöglichen", und dieser Server trennt sie strikt:

| | Semantisch (LSP) — schreibt | Syntaktisch (Tree-sitter) — liest nur |
|---|---|---|
| **Was** | `rename`, Extract Variable/Function, Inline, Format, Code Actions beliebiger Sprache | Parse, Outline, Node an Position |
| **Wie** | Echter Language Server pro Sprache spricht LSP (`textDocument/rename`, `codeAction`, …) | `web-tree-sitter` WASM-Grammatiken |
| **Korrektheit** | Scope-, Typ- und projektweite Referenzauflösung durch den Server der Sprache (z. B. benennt TS-Rename an einer Importstelle nur den Alias um — das ist Server-Semantik, kein Bug) | Nur Syntaxbäume; Spalten sind Byte-Offsets; **niemals** Quelle schreibender Refactorings |

Wer nur heuristisch per Textsuche umbenennt, bricht Code bei Shadowing, Homonymen und
über Datei- und Paketgrenzen hinweg. Darum: **Schreiben geht in diesem MCP ausschließlich
über LSP.** Neue Sprachen = ein Eintrag in der Registry (`src/languages.ts`) mit
LSP-Serverkommando — kein Sprach-Code im MCP selbst.

## Unterstützte Sprachen (32)

TypeScript/JavaScript (TS/JSX), Python, Go, Rust, C/C++, Java, C#, Ruby, PHP, Lua,
Terraform, YAML, JSON/JSONC, HTML, CSS/SCSS/Less, Bash/Zsh, Vue, Svelte, Kotlin, Scala,
Swift, Dart, Elixir, Haskell, OCaml, Zig, Gleam, SQL, Markdown, R, Julia, PowerShell.

Pro Sprache weiß die Registry: Dateiextensionen → LSP-`languageId`, Server-Binary,
`npx`-Paket (für Auto-Install) und Installationshinweis. `list_languages` zeigt live,
was in der Umgebung verfügbar ist.

**Verifiziert mit echten Servern:** TypeScript-Language-Server und Pyright
(Cross-File-Rename; TS zusätzlich Extract-to-Variable) sowie YAML-Language-Server
(Nachladen per npx ab leerem Cache) — siehe
`tests/real-lsp.test.ts` (`REFACTOR_REAL_LSP=1 pnpm test`, lädt die Server per npx).
Alle anderen Sprachen laufen über dieselbe generische LSP-Engine und sind nicht
einzeln gegengetestet.

### Server-Bereitstellung

1. Env-Override (höchste Priorität): `REFACTOR_MCP_LSP_PYTHON_COMMAND="pylsp"` u. ä.
   — auch für Server, die hier nicht registriert sind bzw. Wrapper-Skripte.
2. Binary auf `PATH` (`gopls`, `rust-analyzer`, `clangd`, …).
3. **Auto-Install per `npx`** für npm-bereitgestellte Server
   (TypeScript, Pyright, YAML, JSON/HTML/CSS, Bash, Vue, Svelte, PHP, Markdown):
   `REFACTOR_MCP_AUTO_INSTALL=1` (Default). Das erste Tool für eine Sprache startet
   den Server; er bleibt für Folgecalls laufen (Pool pro Server + Projektroot).

Sonderfall TypeScript: Der TS-Language-Server verweigert den Start ohne
workspace-lokales TypeScript. refactor-mcp bringt TypeScript als Laufzeit-Dependency
mit und übergibt es als Fallback-`tsserver.path` — ein projekt-eigenes TypeScript
(wenn vorhanden) gewinnt weiterhin.

## Tools (19)

Alle Positionen sind **LSP-Standard: 0-basiert**, `character` in UTF-16-Codeunits.
Statt einer Position kann bei symbolbezogenen Tools `symbolName` angegeben werden
(wird über die Dokument-Symbole des Servers aufgelöst).

| Tool | Was |
|---|---|
| `list_languages` | Registry + Verfügbarkeit/Installationshinweise aller Sprachen |
| `server_status` | Server zu einer Datei starten/prüfen (Auflösungsweg, Projektroot, Diagnostics) |
| `rename_symbol` | Semantisches, projektweites Rename (schreibt direkt, Diff in der Antwort) |
| `find_references` | Alle Referenzen auf das Symbol, projektweit |
| `goto_definition` | Definition / Type-Definition / Implementation / Declaration |
| `hover` | Typen/Doku zum Symbol |
| `document_symbols` | Gliederung einer Datei (Klassen, Funktionen, …) |
| `workspace_symbols` | Namenssuche über das ganze Projekt |
| `list_code_actions` | Was der Server an einer Stelle anbietet (Quickfixes, Extract, Inline, …) |
| `apply_code_action` | Eine Code Action ausführen (per Index/Titel/Kind; inkl. Server-Commands) |
| `extract_variable` | Ausdruck in Variable/Konstante extrahieren (Range erforderlich) |
| `extract_function` | Statements in neue Funktion/Methode extrahieren |
| `inline_variable` | Variable durch ihren Initializer ersetzen + Deklaration entfernen |
| `format_document` | Formatieren (ganzes Dokument oder Range) |
| `diagnostics` | Vom Server publizierte Diagnostics einer Datei |
| `lsp_request` | Escape-Hatch: beliebige rohe LSP-Requests an den Server der Datei schicken (`$URI`-Platzhalter; optional WorkspaceEdit-Ergebnis direkt anwenden) |
| `ast_parse` / `ast_outline` / `ast_node_at` | Lesende Tree-sitter-Inspektion (syntaktisch, keine Semantik) |

### Typischer Ablauf für einen Agenten

```text
document_symbols / workspace_symbols   → Symbole und Positionen finden
goto_definition / find_references      → verifizieren, wen es betrifft
rename_symbol | extract_variable | …   → Refactoring (schreibt; Diff zurück)
diagnostics                            → Ergebnis prüfen (leer = sauber)
```

Extract/Inline brauchen meist eine **Range**, die den Ausdruck/die Statements exakt
abdeckt — ein einzelner Cursor reicht vielen Servern nicht. `list_code_actions`
zeigt, was der Server an der Stelle anbietet, wenn es unklar ist.

## Schreibverhalten

**Direkt schreiben ist Default** (`dryRun=false`): Jede Änderung wird sofort auf
Platte geschrieben und als Diff (Datei, Edit-Anzahl, ± Zeilen, Diff-Ausschnitt)
in der Tool-Antwort zurückgemeldet. `dryRun=true` berechnet nur die Vorschau —
bei command-basierten Code Actions geht das prinzipiell nicht (der Server
berechnet die Wirkung beim Ausführen); der Aufruf bricht dann mit erklärender
Fehlermeldung ab statt zu raten.

Führt ein Server eine Aktion per `workspace/executeCommand` aus und schickt
Edits per `workspace/applyEdit` zurück, werden auch diese direkt angewendet
und in der Antwort als `serverInitiated` ausgewiesen. Workspace-*Datei*operationen
(Create/Rename/Delete File) führt der MCP **nicht** aus — sie werden als
`skippedFileOps` gemeldet.

Sicherheit: `REFACTOR_MCP_ALLOWED_ROOTS=/pfad/a,/pfad/b` beschränkt alle
Lese-/Schreibzugriffe (auch server-vorgeschlagene Dateien) auf diese Wurzeln.
Ohne die Variable gilt: lokales Tool, der aufrufende Agent ist vertrauenswürdig —
wie bei jedem Editor/LSP-Client steht und fällt die Sicherheit mit dem Client.

## Konfiguration (Environment)

| Variable | Default | Bedeutung |
|---|---|---|
| `REFACTOR_MCP_AUTO_INSTALL` | `1` | npm-Server per `npx -y` nachladen, wenn nicht auf PATH |
| `REFACTOR_MCP_LSP_<ID>_COMMAND` | – | Serverkommando pro Sprache, z. B. `REFACTOR_MCP_LSP_PYTHON_COMMAND="pylsp"` (einfaches Whitespace-Splitting; für Komplexes: Wrapper-Skript) |
| `REFACTOR_MCP_ALLOWED_ROOTS` | – | Kommagetrennte erlaubte Datei-Wurzeln |
| `REFACTOR_MCP_REQUEST_TIMEOUT_MS` | `30000` | Timeout pro LSP-Request |
| `REFACTOR_MCP_TREESITTER_GRAMMARS` | – | Verzeichnis mit Tree-sitter-`.wasm`-Grammatiken |
| `REFACTOR_MCP_DEBUG` | `0` | Server-Stderr + Details auf stderr (stdout bleibt MCP-Kanal) |

## Tree-sitter-Grammatiken (optional, nur Inspektion)

Die AST-Tools sind optional und brauchen WASM-Grammatiken, die zur
`web-tree-sitter`-ABI (0.27) passen — am einfachsten die aktuellen
Einzelpakete, die ihre `.wasm` mitliefern:

```bash
pnpm add tree-sitter-python tree-sitter-typescript tree-sitter-go tree-sitter-rust  # etc.
```

Alternativ `REFACTOR_MCP_TREESITTER_GRAMMARS=/pfad/zu/wasms` auf ein Verzeichnis
mit `<grammar>.wasm`-Dateien zeigen lassen. **Nicht** verwenden: `tree-sitter-wasms`
(veraltet, ABI passt nicht zu web-tree-sitter 0.27 und lädt mit kryptischem Fehler nicht).

Für die Refactoring-Tools sind **keine** Grammmatiken nötig.

## MCP-Client einrichten

Generisch (stdio):

```json
{
  "mcpServers": {
    "refactor": {
      "command": "node",
      "args": ["/pfad/zu/refactor-mcp/dist/index.js"]
    }
  }
}
```

OpenCode (`~/.config/opencode/opencode.jsonc`, lokales Format):

```jsonc
"mcp": {
  "servers": {
    "refactor": {
      "type": "local",
      "command": ["node", "/pfad/zu/refactor-mcp/dist/index.js"]
    }
  }
}
```

Nach `pnpm publish` geht auch `npx -y @all-the.rest/refactor-mcp`.

## Entwicklung

Voraussetzung: Node ≥ 20 und pnpm (die Version steht gepinnt im
`packageManager`-Feld von `package.json`; z. B. per Corepack oder als
Standalone-Installation). Es gibt kein `package-lock.json` mehr —
`pnpm-lock.yaml` ist das Lockfile.

```bash
pnpm install --frozen-lockfile
pnpm run build        # tsc → dist/
pnpm test             # Unit + Fake-LSP-E2E + MCP-Protokoll-E2E (pretest baut dist)
REFACTOR_REAL_LSP=1 pnpm test   # zusätzlich echte Server (npx-Downloads)
pnpm pack --dry-run
```

Tests mit optional installierter Grammar laufen automatisch mit
(z. B. `pnpm add tree-sitter-python` lokal zum Entwickeln —
wird **nicht** committet; danach `package.json`/`pnpm-lock.yaml` per
`git checkout -- package.json pnpm-lock.yaml` zurücksetzen).

Qualitäts-Gates laufen zusätzlich über [ratchet](https://github.com/all-the-rest/ratchet-cli)
(Regeln in `ratchet.config.jsonc`, Baseline in `ratchet.baseline.json` —
Preset `agent-rules` plus projekt-eigene Zähler für Dependency-Anzahl,
TODO-Marker und Maschinenpfade in `src/`). Lokal `ratchet check` vor jedem
Commit ausführen (Commits tragen einen `Verify:`-Footer); in CI laufen die
Gates als `agent-gates.yml` sowie als Schritt im Publish-Workflow vor dem
`pnpm publish`. Die Baseline bewegt sich nur in der deklarierten Richtung
(Decke darf nur sinken) — zurück geht es nur per `ratchet baseline raise`
mit Begründung.

### Veröffentlichung (npm, Trusted Publishing)

Releases laufen über GitHub Actions (`.github/workflows/publish.yml`) mit
npm **Trusted Publishing (OIDC)** — kein langlebiges npm-Token im Repo oder
in GitHub Secrets. Ablauf: Version in `package.json` bumpen, Tag `v<version>`
pushen; der Workflow installiert mit pnpm, baut, testet und publiziert mit
`pnpm publish --access public --provenance`. Voraussetzung auf npmjs.com:
Paket existiert bereits (Erst-Publish manuell per `npm login`), und ein
Trusted Publisher ist konfiguriert (GitHub Actions, Org `all-the-rest`,
Repo `refactor-mcp`, Workflow `publish.yml`, „npm publish“ erlaubt).
Nach dem ersten erfolgreichen Trusted Publish wird der manuelle
Token-Zugang auf npmjs.com wieder geschlossen („Require two-factor
authentication and disallow tokens“).

### Neue Sprache hinzufügen

Ein Eintrag in `src/languages.ts` genügt: Extensionen, `languageId` (ggf. pro
Extension), Server-Spec (PATH-Binaries und/oder npm-Paket) und Installationshinweis.
Danach stehen alle 19 Tools für diese Sprache zur Verfügung — die Engine
(`src/lsp/`) ist sprachagnostisch.

## Grenzen (bewusst)

- **UTF-16-Positionskodierung** wird mit Servern verhandelt (LSP-Default);
  Server, die nur UTF-8 anbieten, sind nicht im Scope.
- Positionsgenauigkeit ist so gut wie die des jeweiligen Servers — bei
  Call-Sites bestimmt der Server die Rename-Semantik (s. o. Alias-Beispiel).
- Keine Workspace-Dateioperationen (Create/Rename/Delete), keine CodeLens/SemanticTokens.
- Diagnostics sind die des Servers (publishDiagnostics); manche Server publizieren
  erst nach Edits oder auf Anfrage — `diagnostics` wartet kurz und meldet leer ehrlich.
