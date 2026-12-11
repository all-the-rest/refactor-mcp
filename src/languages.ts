// Language registry: file extensions -> LSP languageId + server spec.
//
// Refactorings are delegated to real language servers (semantic). This
// registry is the "many languages" surface: for each language it knows the
// server binary, the npx package that provides it on demand, and an install
// hint when neither is available. Override any server per language with
// REFACTOR_MCP_LSP_<ID>_COMMAND (see config.ts).

export interface LspServerSpec {
  /** Stable id, also used for the env override suffix (upper-cased). */
  id: string;
  displayName: string;
  /** Binary names tried on PATH, in order. */
  commandCandidates?: string[];
  commandArgs?: string[];
  /** npm package providing the server bin; used via `npx -y` when auto-install is on. */
  npxPackage?: string;
  /** Binary name inside npxPackage (defaults to the package's main bin). */
  npxBin?: string;
  npxArgs?: string[];
  installHint: string;
}

export interface LanguageDef {
  id: string;
  /** Extensions without dot, lower-case. */
  extensions: string[];
  defaultLanguageId: string;
  /** Per-extension languageId overrides (e.g. tsx -> typescriptreact). */
  languageIds?: Record<string, string>;
  lsp: LspServerSpec;
  /** Base names tried for tree-sitter WASM grammars (AST inspection only). */
  treeSitterGrammars?: string[];
}

function npm(
  id: string,
  displayName: string,
  npxPackage: string,
  npxBin: string,
  npxArgs: string[],
  commandCandidates?: string[],
): LspServerSpec {
  return {
    id,
    displayName,
    commandCandidates,
    npxPackage,
    npxBin,
    npxArgs,
    installHint: `pnpm add -g ${npxPackage}  (or enable auto-install: REFACTOR_MCP_AUTO_INSTALL=1)`,
  };
}

function binary(
  id: string,
  displayName: string,
  commandCandidates: string[],
  installHint: string,
  commandArgs?: string[],
): LspServerSpec {
  return { id, displayName, commandCandidates, commandArgs, installHint };
}

export const LANGUAGES: LanguageDef[] = [
  {
    id: 'typescript',
    extensions: ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'],
    defaultLanguageId: 'typescript',
    languageIds: {
      ts: 'typescript', mts: 'typescript', cts: 'typescript',
      tsx: 'typescriptreact',
      js: 'javascript', mjs: 'javascript', cjs: 'javascript',
      jsx: 'javascriptreact',
    },
    lsp: npm('typescript', 'TypeScript Language Server', 'typescript-language-server', 'typescript-language-server', ['--stdio'], ['typescript-language-server']),
    treeSitterGrammars: ['typescript', 'tsx'],
  },
  {
    id: 'python',
    extensions: ['py', 'pyi'],
    defaultLanguageId: 'python',
    lsp: npm('python', 'Pyright', 'pyright', 'pyright-langserver', ['--stdio'], ['pyright-langserver', 'pyright']),
    treeSitterGrammars: ['python'],
  },
  {
    id: 'go',
    extensions: ['go'],
    defaultLanguageId: 'go',
    lsp: binary('go', 'gopls', ['gopls'], 'go install golang.org/x/tools/gopls@latest'),
    treeSitterGrammars: ['go'],
  },
  {
    id: 'rust',
    extensions: ['rs'],
    defaultLanguageId: 'rust',
    lsp: binary('rust', 'rust-analyzer', ['rust-analyzer'], 'rustup component add rust-analyzer'),
    treeSitterGrammars: ['rust'],
  },
  {
    id: 'cpp',
    extensions: ['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx'],
    defaultLanguageId: 'c',
    languageIds: { cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', h: 'c' },
    lsp: binary('cpp', 'clangd', ['clangd'], 'install clangd (LLVM package of your distro)'),
    treeSitterGrammars: ['cpp', 'c'],
  },
  {
    id: 'java',
    extensions: ['java'],
    defaultLanguageId: 'java',
    lsp: binary('java', 'Eclipse JDT LS', ['jdtls', 'java-language-server'], 'install org.eclipse.jdt.ls (e.g. via your package manager / vscode-java)'),
    treeSitterGrammars: ['java'],
  },
  {
    id: 'csharp',
    extensions: ['cs', 'csx'],
    defaultLanguageId: 'csharp',
    lsp: binary('csharp', 'C# Language Server', ['csharp-ls', 'OmniSharp'], 'dotnet tool install -g csharp-ls  (or install OmniSharp)'),
    treeSitterGrammars: ['c_sharp', 'csharp'],
  },
  {
    id: 'ruby',
    extensions: ['rb', 'rake', 'gemspec', 'ru'],
    defaultLanguageId: 'ruby',
    lsp: binary('ruby', 'Ruby LSP', ['ruby-lsp'], 'gem install ruby-lsp'),
    treeSitterGrammars: ['ruby'],
  },
  {
    id: 'php',
    extensions: ['php'],
    defaultLanguageId: 'php',
    lsp: npm('php', 'Intelephense', 'intelephense', 'intelephense', ['--stdio'], ['intelephense']),
    treeSitterGrammars: ['php'],
  },
  {
    id: 'lua',
    extensions: ['lua'],
    defaultLanguageId: 'lua',
    lsp: binary('lua', 'Lua Language Server', ['lua-language-server'], 'install lua-language-server from its releases / package manager'),
    treeSitterGrammars: ['lua'],
  },
  {
    id: 'terraform',
    extensions: ['tf', 'tfvars'],
    defaultLanguageId: 'terraform',
    lsp: binary('terraform', 'Terraform LS', ['terraform-ls'], 'install terraform-ls from HashiCorp releases', ['serve']),
    treeSitterGrammars: ['hcl'],
  },
  {
    id: 'yaml',
    extensions: ['yml', 'yaml'],
    defaultLanguageId: 'yaml',
    lsp: npm('yaml', 'YAML Language Server', 'yaml-language-server', 'yaml-language-server', ['--stdio'], ['yaml-language-server']),
    treeSitterGrammars: ['yaml'],
  },
  {
    id: 'json',
    extensions: ['json', 'jsonc'],
    defaultLanguageId: 'json',
    languageIds: { jsonc: 'jsonc' },
    lsp: npm('json', 'VS Code JSON Language Server', 'vscode-langservers-extracted', 'vscode-json-language-server', ['--stdio'], ['vscode-json-language-server']),
    treeSitterGrammars: ['json'],
  },
  {
    id: 'html',
    extensions: ['html', 'htm'],
    defaultLanguageId: 'html',
    lsp: npm('html', 'VS Code HTML Language Server', 'vscode-langservers-extracted', 'vscode-html-language-server', ['--stdio'], ['vscode-html-language-server']),
    treeSitterGrammars: ['html'],
  },
  {
    id: 'css',
    extensions: ['css', 'scss', 'less'],
    defaultLanguageId: 'css',
    languageIds: { scss: 'scss', less: 'less' },
    lsp: npm('css', 'VS Code CSS Language Server', 'vscode-langservers-extracted', 'vscode-css-language-server', ['--stdio'], ['vscode-css-language-server']),
    treeSitterGrammars: ['css', 'scss'],
  },
  {
    id: 'bash',
    extensions: ['sh', 'bash', 'zsh'],
    defaultLanguageId: 'shellscript',
    lsp: npm('bash', 'Bash Language Server', 'bash-language-server', 'bash-language-server', ['start'], ['bash-language-server']),
    treeSitterGrammars: ['bash'],
  },
  {
    id: 'vue',
    extensions: ['vue'],
    defaultLanguageId: 'vue',
    lsp: npm('vue', 'Vue Language Server (Volar)', '@vue/language-server', 'vue-language-server', ['--stdio'], ['vue-language-server']),
    treeSitterGrammars: ['vue'],
  },
  {
    id: 'svelte',
    extensions: ['svelte'],
    defaultLanguageId: 'svelte',
    lsp: npm('svelte', 'Svelte Language Server', 'svelte-language-server', 'svelte-language-server', ['--stdio'], ['svelte-language-server']),
    treeSitterGrammars: ['svelte'],
  },
  {
    id: 'kotlin',
    extensions: ['kt', 'kts'],
    defaultLanguageId: 'kotlin',
    lsp: binary('kotlin', 'Kotlin Language Server', ['kotlin-language-server'], 'install kotlin-language-server from its releases'),
    treeSitterGrammars: ['kotlin'],
  },
  {
    id: 'scala',
    extensions: ['scala', 'sc'],
    defaultLanguageId: 'scala',
    lsp: binary('scala', 'Metals', ['metals'], 'install Metals (https://scalameta.org/metals/docs/editors/setup/)'),
    treeSitterGrammars: ['scala'],
  },
  {
    id: 'swift',
    extensions: ['swift'],
    defaultLanguageId: 'swift',
    lsp: binary('swift', 'SourceKit-LSP', ['sourcekit-lsp'], 'install a Swift toolchain (provides sourcekit-lsp)'),
    treeSitterGrammars: ['swift'],
  },
  {
    id: 'dart',
    extensions: ['dart'],
    defaultLanguageId: 'dart',
    lsp: binary('dart', 'Dart Analysis Server', ['dart'], 'install the Dart SDK', ['language-server', '--protocol=lsp']),
    treeSitterGrammars: ['dart'],
  },
  {
    id: 'elixir',
    extensions: ['ex', 'exs'],
    defaultLanguageId: 'elixir',
    lsp: binary('elixir', 'ElixirLS', ['elixir-ls', 'language_server'], 'install ElixirLS from its releases'),
    treeSitterGrammars: ['elixir'],
  },
  {
    id: 'haskell',
    extensions: ['hs', 'lhs'],
    defaultLanguageId: 'haskell',
    lsp: binary('haskell', 'HLS', ['haskell-language-server-wrapper', 'hls'], 'ghcup install hls'),
    treeSitterGrammars: ['haskell'],
  },
  {
    id: 'ocaml',
    extensions: ['ml', 'mli'],
    defaultLanguageId: 'ocaml',
    lsp: binary('ocaml', 'ocaml-lsp', ['ocaml-lsp'], 'opam install ocaml-lsp-server'),
    treeSitterGrammars: ['ocaml'],
  },
  {
    id: 'zig',
    extensions: ['zig', 'zon'],
    defaultLanguageId: 'zig',
    lsp: binary('zig', 'ZLS', ['zls'], 'install zls (https://github.com/zigtools/zls)'),
    treeSitterGrammars: ['zig'],
  },
  {
    id: 'gleam',
    extensions: ['gleam'],
    defaultLanguageId: 'gleam',
    lsp: binary('gleam', 'Gleam LSP', ['gleam'], 'install Gleam (https://gleam.run/getting-started/installation/)', ['lsp']),
    treeSitterGrammars: ['gleam'],
  },
  {
    id: 'sql',
    extensions: ['sql'],
    defaultLanguageId: 'sql',
    lsp: binary('sql', 'SQLS', ['sqls', 'sqllanguage', 'sql-language-server'], 'go install github.com/lighttiger2505/sqls@latest'),
    treeSitterGrammars: ['sql'],
  },
  {
    id: 'markdown',
    extensions: ['md', 'markdown'],
    defaultLanguageId: 'markdown',
    lsp: npm('markdown', 'VS Code Markdown Language Server', 'vscode-langservers-extracted', 'vscode-markdown-language-server', ['--stdio'], ['vscode-markdown-language-server']),
    treeSitterGrammars: ['markdown'],
  },
  {
    id: 'r',
    extensions: ['r'],
    defaultLanguageId: 'r',
    lsp: binary('r', 'R Language Server', ['R', 'languageserver'], 'Rscript -e "install.packages(\'languageserver\')" then point REFACTOR_MCP_LSP_R_COMMAND at your wrapper'),
    treeSitterGrammars: ['r'],
  },
  {
    id: 'julia',
    extensions: ['jl'],
    defaultLanguageId: 'julia',
    lsp: binary('julia', 'Julia LanguageServer', ['julia'], 'julia -e \'using Pkg; Pkg.add("LanguageServer")\' and set REFACTOR_MCP_LSP_JULIA_COMMAND to your server launcher', ['--startup-file=no', '--project=.', '-e', 'using LanguageServer; runserver()']),
    treeSitterGrammars: ['julia'],
  },
  {
    id: 'powershell',
    extensions: ['ps1', 'psm1', 'psd1'],
    defaultLanguageId: 'powershell',
    lsp: binary('powershell', 'PowerShell Editor Services', ['pwsh', 'powershell'], 'install PowerShell Editor Services and set REFACTOR_MCP_LSP_POWERSHELL_COMMAND'),
    treeSitterGrammars: ['powershell'],
  },
];

const byExtension = new Map<string, LanguageDef>();
for (const lang of LANGUAGES) {
  for (const ext of lang.extensions) {
    byExtension.set(ext.toLowerCase(), lang);
  }
}

export function languageForExtension(ext: string): LanguageDef | undefined {
  return byExtension.get(ext.toLowerCase().replace(/^\./, ''));
}

export function languageForFile(filePath: string): LanguageDef | undefined {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return undefined;
  return languageForExtension(filePath.slice(dot + 1));
}

export function languageIdFor(lang: LanguageDef, filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  const ext = dot >= 0 ? filePath.slice(dot + 1).toLowerCase() : '';
  return lang.languageIds?.[ext] ?? lang.defaultLanguageId;
}

export function languageById(id: string): LanguageDef | undefined {
  return LANGUAGES.find((l) => l.id === id);
}
