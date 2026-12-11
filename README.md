# biome-plugin-boundaries

Import boundaries for [Biome](https://biomejs.dev): say which folders may import from which, and `biome check` reports the rest. It
does for Biome the main job that `eslint-plugin-boundaries` does for ESLint.

```text
src/domain/user.ts:3:20  × Layer "domain" may not import layer "infra". Import: "../infra/db".
```

Needs Biome 2.6.5 or later and Node 20 or later. Biome calls JavaScript plugins a developer preview that can change in any patch
release, so pin your Biome version.

## Setup

1. Install it.

   ```console
   $ npm install --save-dev --save-exact @biomejs/biome
   $ npm install --save-dev biome-plugin-boundaries
   ```

2. Create `boundaries.config.mjs` next to `biome.json`.

   ```js
   export default {
     layers: {
       shared: "src/shared/**",
       features: { files: "src/features/*/**", isolate: true },
       app: "src/app/**",
     },
     rules: [
       { from: "*", allow: "shared" },
       { from: "app", allow: "features" },
     ],
   };
   ```

3. Run `npx biome-boundaries sync`. It checks the config against your files and writes `boundaries.generated.mjs`.

   ```text
   boundaries.generated.mjs written. shared: 12, features: 48, app: 9. In no layer, so not checked: 3.
   ```

4. Add that file to `biome.json`.

   ```json
   { "plugins": ["./boundaries.generated.mjs"] }
   ```

5. Run `sync` before Biome, so it always knows the current files.

   ```json
   { "scripts": { "lint": "biome-boundaries sync && biome check" } }
   ```

You can commit the generated file or ignore it. If you ignore it, run `sync` after installing too, because Biome stops with an error
when the file is missing. `biome-boundaries sync --check` fails if the file is out of date, for a CI that only runs `biome ci`.

## What sync is for

A Biome plugin cannot read files. `sync` gives it what it needs: your file names, tsconfig `paths` and `baseUrl`, `imports` in
package.json, and the packages of an npm, pnpm or Yarn workspace. It also stops, with a message, when a layer matches no files, because
a typo in a folder name would otherwise switch a rule off without anyone noticing.

## Config

| Option | Meaning |
|---|---|
| `layers` | Name to a glob, a list of globs, or `{ files, isolate, allowEmpty }`. A file belongs to the **first** layer that matches, so put the specific ones first. |
| `layers.*.isolate` | `true` keeps the folders of one layer apart: `features/cart` may not import `features/pay`. |
| `layers.*.allowEmpty` | `true` accepts a layer that has no files yet. |
| `rules` | `{ from, allow, deny, kind, message }`. `"*"` means every layer. Later rules win. In one rule `deny` beats `allow`. `kind: "type"` or `"value"` limits a rule to that kind of import. |
| `default` | `"deny"` (default) or `"allow"`, for pairs no rule mentions. Imports inside one layer are always fine, unless `isolate` is on. |
| `typeImports` | `"check"` (default) or `"ignore"`. |
| `aliases` | Aliases that are not in tsconfig, such as Vite's: `{ "@/*": "src/*" }`. |
| `callees` | Calls treated as imports. Default `["require"]`. For example, add `"jest.mock"`. |
| `severity` | `"error"` (default), `"warning"`, `"information"` or `"hint"`. |
| `root` | The project folder, relative to the config. Default `"."`. |
| `message` | Text added to every report. |

Globs know `**`, `*`, `?` and `{a,b}`. A folder name alone means everything in it. Brackets and parentheses are plain characters, so
`src/app/[id]/(main)/**` works.

Biome loads the config as well, so it can import other JavaScript files but not Node's modules.

Suppress one import with `// biome-ignore lint/plugin/boundary: reason`.

## What it checks

`import`, `export ... from`, `import type`, `import x = require()`, `import("...")`, `require("...")` and `import("...").Type`. An import
that starts with `@/` or `~/` and matches no alias is reported too, because it could not be checked.

Not checked: computed paths such as `` import(`./${name}`) ``, npm packages, files in no layer, and any `<script>` after the first one in a Vue or
Svelte file, which Biome does not show to plugins.

## Limits

- **Nested `biome.json` files** drop the plugin for their folder unless they have `"extends": "//"`.
- **Editors** do not notice a new `sync` until `biome.json` is saved or the Biome server restarts.
- **Yarn Plug'n'Play** does not work, because Biome cannot load packages from it. Use `nodeLinker: node-modules`.
- **Symbolic links:** a file that Biome is given through a link from outside the project is not checked.
- It depends on two things Biome does not document: a plugin may import other JavaScript files, and an error trace shows where the plugin
  is. If either goes away, the plugin stops with an error. It does not pass quietly.
- No rules for npm packages, no Nx tags, and no import of an ESLint config.

## Compared with eslint-plugin-boundaries

On two test projects both report the same imports, apart from these: `import { type A }` counts as a type import here, and ESLint needs extra
parsers for Vue. The tests list every difference.

## About

AI tools were used to write this code. The tests run the real `biome check` on small projects and compare the results with
`eslint-plugin-boundaries` and with TypeScript's own import resolution.

`npm test` runs them. `node bench/run.js` times the plugin, and `node test/lsp.manual.js` tries the language server.
