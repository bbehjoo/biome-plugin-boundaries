# Notes: can a Biome plugin enforce module boundaries?

Measured 2026-12-10 on Windows 11, Node 26, Biome 2.6.10 unless stated. Yes, it works, with a JavaScript plugin.

## What a plugin can see

| | JavaScript plugin | GritQL plugin |
|---|---|---|
| File path | `ctx.filePath`, absolute | `$filename`, absolute. The docs say it has none. The test plugin using it worked on 2.4.0 to 2.6.10 and not on 2.0.0 or 2.3.0 |
| Import text | Yes, from the syntax tree | Yes, `JsModuleSource()`. `import()` and `require()` are not covered by it |
| Rule options | None | None |
| Read a file or JSON | No. `node:fs` is "module not found", and JSON is parsed as JavaScript and fails | No way found |
| Import other JS files | Yes: relative `.js` and `.ts` with extension, and npm packages by name. ESM only | Not tried |
| Globals | Language built-ins only. No `process`, `console`, `require` or `fetch`. `import.meta.url` is undefined | Does not apply |
| Own location | Only through `new Error().stack` | No |
| State between files | Yes. Modules load once per worker thread, 16 here | Not tried |
| Custom functions | Any JavaScript | No: a `js` function does not compile |

Importing other files is what makes this usable, and Biome's docs do not mention it.

## Design

`boundaries.config.mjs` holds the rules. `biome-boundaries sync` checks it and writes `boundaries.generated.mjs`, which Biome loads: it imports
the config and this package and carries the file list, tsconfig paths, package.json `imports` and workspace packages.

The first version had no file list by default and let the user's own file be the plugin. A review on 2026-12-10 found that several ordinary setups
then checked nothing and still passed: a typo in a folder, a relative `root` on Linux, the inside of a workspace package. So `sync` became a
required step that refuses a config with a layer that matches nothing, and Biome fails when its output is missing. Biome ignores conditions in
`exports`, so one entry for Node and another for Biome was not possible.

Rejected:
- **Plugin inside the package that finds a config file.** It cannot read files or learn where the project is.
- **Generate GritQL.** It would run on 2.4.0 and later. But with no path arithmetic, `../infra` needs one pattern per folder depth
  and layer, aliases add more, and every rule change needs a regenerate. A hand-written pattern for one depth worked.

## Import forms

Caught: default, named, namespace and bare imports, `import type`, inline `type`, JSON import with attributes,
`export {} from`, `export * from`, `export * as`, `export type {} from`, `import x = require()`, `import("./x").T`,
`typeof import("./x")`, `import("./x")`, `` import(`./x`) ``, `require("./x")`, and any call listed in `callees`.
Also the script part of a `.vue` file, `.cjs`, `.tsx`, and imports in a file with a syntax error further down.

Not caught: a path with `${}` or a variable in it. `declare module "./x"` is deliberately ignored. A local function
that happens to be called `require` would be treated as an import.

## Biome versions

JavaScript plugins arrived with 2.6. npm has no Windows or Linux x64 binary for 2.6.0 or 2.6.1, so 2.6.2 (2026-10-21) is the
first that installs. 2.6.2 to 2.6.10 is nine releases in 43 days. 2.0.0 to 2.5.15 refuse a `.js` plugin with an error.

The tests pass on all nine, except that `biome lint --suppress` does nothing for plugins before 2.6.8.

| Release | Change to the plugin API, from comparing the published types and probing the binaries |
|---|---|
| 2.6.5 | Added `nodeKinds`, `tokenKinds`, `descendants`, `walk`. A crash in a plugin became an error: on 2.6.2 to 2.6.4 it exits 0 |
| 2.6.7 | **Breaking:** `semantic()` removed, replaced by `{ semantic: true }`. Added `grit()`. Not used here |
| 2.6.8 | `--suppress` covers plugins |
| 2.6.9 | Added comment and whitespace access. Two optional-type changes on one Svelte node |
| 2.6.3, 2.6.4, 2.6.6, 2.6.10 | Nothing removed |

So the API broke once in nine releases, and not in a part this plugin uses. It uses six things: `ast`, `defineRule`,
`registerDiagnostic`, `ctx.filePath`, node fields and module imports. Two are undocumented: module imports and the stack
trace that gives the root. Losing imports would end this design. Losing the stack trace would force an absolute `root`.

## Against eslint-plugin-boundaries 7.4.5

Generated project, 20,000 imports: 126 violations each, same file, line and column for all 126.

Fixtures, with the differences asserted in `test/eslint.test.js`:

| Fixture | Biome | ESLint | Both |
|---|---|---|---|
| layered | 27 | 31 | 25 |
| monorepo | 7 | 5 | 5 |

- Only ESLint (6): four lines carry `biome-ignore` comments. Two are `{ type X }` imports, which ESLint counts as value
  imports and this plugin counts as type-only.
- Only Biome (4): a `.vue` file (no Vue parser was set up for ESLint), a file with a syntax error, a package whose `dist` is
  not built, and a package subpath that does not resolve.

Where TypeScript's own resolver finds a project file, `sync` lists the same one (`test/resolution.test.js`).

## Speed

2,000 files, 20,000 imports, `biome lint`, median of 9 runs. Other work was running on the machine, so treat as rough.

| | Without | With | Added |
|---|---|---|---|
| No other rules | 196 ms | 534 ms | 338 ms |
| Recommended rules | 505 ms | 1,089 ms | 584 ms |

Measured again on 2026-12-11. A plugin that does nothing costs about nothing. The file list
adds little. ESLint with only its boundaries rule took about 25 s on the same project. The first version added 1.4 s,
because regular expressions are slow in Biome's engine (Boa). Plain prefix tests fixed most of it.

## Editor

`node test/lsp.manual.js` speaks to `biome lsp-proxy`: reports arrive on open and on unsaved edits. A change to
`boundaries.generated.mjs` is not picked up until `biome.json` changes or the server restarts. Not tried in a real editor.

## Not verified

macOS, a real editor, Svelte and Astro files, Yarn Plug'n'Play.

Checked since the first notes: Linux, pnpm and Yarn 1 workspaces, and real repositories. On excalidraw, trpc, TanStack Query, cal.com and
others, `sync` named the same file as TypeScript's resolver for every import that leads to a project file, apart from 2 of 10,119 in
cal.com, where the import is written in another letter case than the file.
