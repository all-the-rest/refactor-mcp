# Übergabe — refactor-mcp an anderen PC + npm-Veröffentlichung

Diese Datei enthält (1) den kopierfertigen Übergabe-Prompt für einen Agenten auf dem
anderen PC und (2) die dazugehörigen Transfer-/Publish-Details als Referenz.

Aktueller Stand (von dem der Prompt ausgeht):

- Repo lokal unter `/projects/refactor-mcp`, Branch `master`, **kein Git-Remote**, **nicht auf npm veröffentlicht**
- Paketname: `@all-the.rest/refactor-mcp`, Version `0.1.0`, `publishConfig.access = public`
- Tests grün: Default-Suite 22 bestanden; echte Server (TypeScript, Pyright, YAML)
  per `REFACTOR_REAL_LSP=1` getestet (inkl. npx-Nachladen ab leerem Cache)
- Auf dem Quell-PC gab es **kein npm-Login** (`npm whoami` → `ENEEDAUTH`) — deshalb ist
  die Veröffentlichung unten als Auftrag formuliert. Der Scope `@all-the.rest` existiert
  bereits (`@all-the.rest/email-mcp@0.1.0` ist publiziert); Voraussetzung ist ein
  Login als Scope-Eigner auf dem Ziel-PC.

Transfer des Repos auf den anderen PC: ein Git-Bundle genügt
(`git bundle create refactor-mcp.bundle master`, im Ziel: `git clone refactor-mcp.bundle refactor-mcp`).
Paket-Tarball als Alternative: `npm pack` → `all-the.rest-refactor-mcp-0.1.0.tgz`.

---

## Übergabe-Prompt (ab hier kopieren)

```text
Du übernimmst das Projekt „refactor-mcp" auf diesem PC. Arbeitsverzeichnis wird
~/refactor-mcp (aus dem mitgebrachten Git-Bundle refactor-mcp.bundle geklont,
Branch master). Lies zuerst README.md (Architektur, Tool-Tabelle, Konfiguration)
und AGENTS.md (Projektregeln) vollständig.

Was das Projekt ist:
Ein stdio-MCP-Server (TypeScript/Node, @modelcontextprotocol/sdk) für semantische
Refactorings. Schreibende Refactorings laufen ausschließlich über echte Language
Server per LSP (eigener LSP-Client, Prozess-Pool pro Server + Projektroot,
WorkspaceEdit anwenden, auch server-initiierte applyEdit-Requests). Tree-sitter
(web-tree-sitter, WASM) wird nur lesend für AST-Inspektion genutzt — keine
heuristischen Schreib-Tools auf Syntaxbasis ergänzen. 19 Tools, 32 Sprachen in
src/languages.ts; Server-Auflösung: Env-Override
REFACTOR_MCP_LSP_<ID>_COMMAND → PATH-Binary → npx-Auto-Install
(REFACTOR_MCP_AUTO_INSTALL=1, Default). Schreibverhalten: direkt schreiben,
dryRun nur als Option. Positionen sind 0-basiert (LSP, UTF-16).

Schritt 1 — Stand verifizieren (vor jeder Änderung):
  git log --oneline -3 && git status
  npm ci && npm run build && npm test
  Erwartung: Default-Suite grün (22 Tests; gated Real-/Tree-sitter-Tests übersprungen).
  Optional, wenn Netz/Zeit es hergeben: REFACTOR_REAL_LSP=1 npm test
  (lädt per npx echte Server und testet TS-/Pyright-Rename + YAML-Nachladen).
  RAM: nur einen schweren Lauf zur Zeit; vorher MemAvailable in /proc/meminfo prüfen.

AUFTRAG — Schritt 2 — Veröffentlichung auf npm durchführen:
Ziel ist die öffentliche Erstveröffentlichung von @all-the.rest/refactor-mcp@0.1.0.
Führe sie aus, nicht nur vorbereiten:
  1. npm whoami
     - Falls ENEEDAUTH / nicht eingeloggt: npm login interaktiv ausführen lassen
       (braucht den Nutzer bzw. dessen Zugangsdaten — niemals Token/Secrets in
       Dateien, Logs oder Antworten schreiben).
     - Prüfe: Der Login muss Eigner des Scopes @all-the.rest sein (dort liegt
       bereits @all-the.rest/email-mcp). Ist er es nicht, NICHT unter improvisiertem
       Namen publizieren, sondern beim Nutzer nach dem korrekten Scope/Paketnamen fragen.
  2. npm view @all-the.rest/refactor-mcp version
     - Erwartung vor dem Publish: 404 / not found (Erstveröffentlichung).
       Steht dort bereits eine Version, beim Nutzer nachfragen statt Versionskonflikt zu erzeugen.
  3. Vor dem Publish die Gates frisch laufen lassen:
       npm run build && npm test && npm pack --dry-run
     - Tarball-Inhalt prüfen: dist/, README.md, LICENSE, package.json — keine
       node_modules, keine tests/, keine Secrets. prepack baut dist automatisch.
     - package.json hat bereits publishConfig.access=public; bin=refactor-mcp zeigt auf dist/index.js.
  4. Veröffentlichen:
       npm publish --access public
     - Falls 2FA/OTP verlangt wird: Nutzer um OTP bitten. Bei Fehlern (Scope,
       Versionskonflikt, fehlende Rechte) den exakten Fehler zeigen und stoppen,
       statt Workarounds wie Namenswechsel zu erfinden.
  5. Nach dem Publish verifizieren:
       npm view @all-the.rest/refactor-mcp version dist.tarball
       → muss 0.1.0 zeigen.
     Rauchtest aus einem leeren Temp-Verzeichnis (Server ist stdio-MCP; er wartet
     auf JSON-RPC auf stdin, „started" kommt auf stderr):
       cd <tempdir> && timeout 20s npx -y @all-the.rest/refactor-mcp < /dev/null || true
       Erwartung: stderr meldet „refactor-mcp: started …" (Exit durch EOF/Timeout ist ok).
     Optional, wenn ein MCP-Client verfügbar ist: Server als
       { command: "npx", args: ["-y", "@all-the.rest/refactor-mcp"] }
       registrieren und list_languages aufrufen (32 Sprachen erwartet).

Schritt 3 — Abschluss dieses Auftrags:
  - Kurzer Abschlussbericht: veröffentlichte Version + URL (npmjs.com/package/@all-the.rest/refactor-mcp),
    Testergebnisse, was verifiziert wurde (Test 5.5), offene Punkte.
  - Keine Secrets, Tokens oder Zugangsdaten in Bericht, Commits oder Dateien.
  - Falls ein Git-Remote gewünscht ist: erst mit dem Nutzer abstimmen (kein Remote
    ist bekannt); ggf. GitHub-Repo anlegen und master pushen. Das Bundle im
    Zielverzeichnis ist kein Remote-Ersatz für die Zukunft — nach dem ersten Push
    die Remote-URL in package.json repository nachziehen, falls publiziert wird
    (Feld fehlt aktuell bewusst, weil kein Remote bekannt war).

Bekannte Grenzen / ehrliche Nicht-Verifikation (nicht als fertig verkaufen):
  - Außer TypeScript, Pyright und YAML sind die übrigen 29 Sprachen über dieselbe
    LSP-Engine angebunden, aber nicht einzeln gegengetestet.
  - Nur UTF-16-Positionskodierung; Workspace-Dateioperationen (Create/Rename/Delete
    File) werden als skippedFileOps gemeldet, nicht ausgeführt.
  - TS-Rename an einer Import-/Verwendungsstelle benennt nur den lokalen Alias um
    (korrekte Server-Semantik); projektweites Rename an der Deklaration auslösen.
  - Tree-sitter-Tools brauchen optionale Grammmatiken (aktuelle Einzelpakete wie
    tree-sitter-python; NICHT tree-sitter-wasms — ABI-veraltet zu web-tree-sitter 0.27).

Regeln:
  - Bei Tool-Änderungen die Tool-Tabelle in README.md mitactualisieren.
  - Build, Tests und npm pack --dry-run müssen vor jeder Veröffentlichung grün sein.
  - Eine neue Sprache = Eintrag in src/languages.ts, kein sprachspezifischer Engine-Code.
```

---

## Referenz: Publish-Schritte (Kurzform)

```bash
# Voraussetzung: npm login als Eigner von @all-the.rest, Version 0.1.0 noch nicht vergeben
npm ci
npm run build
npm test
npm pack --dry-run            # Inhalt gegenprüfen
npm publish --access public   # Erstveröffentlichung
npm view @all-the.rest/refactor-mcp version
```
