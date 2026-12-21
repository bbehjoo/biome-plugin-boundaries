# biome-plugin-boundaries

Import boundaries for [Biome](https://biomejs.dev): say which folders may import from which, and `biome check` reports the rest. It
does for Biome the main job that `eslint-plugin-boundaries` does for ESLint.

```text
src/domain/user.ts:3:20 plugin ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  × Layer "domain" may not import layer "infra". Import: "../infra/db".

  > 3 │ import { db } from "../infra/db";
      │                    ^^^^^^^^^^^^^
```

Needs Biome 2.6.5 or later and Node 20 or later. Biome calls JavaScript plugins a developer preview that can change in any patch
release, so pin your Biome version.

## Setup

1. Install it.

   ```console
   $ npm install --save-dev --save-exact @biomejs/biome@latest
   $ npm install --save-dev biome-plugin-boundaries
   ```

   If you had an older Biome, run `npx biome migrate --write` next. If there is no `biome.json` yet, `npx biome init` makes one. With
   pnpm use `pnpm add -D -w`, with Yarn `yarn add -D`.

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

3. Add the file that the next step writes to `biome.json`. Until you do, Biome does not run the rules, and `sync` says so.

   ```json
   { "plugins": ["./boundaries.generated.mjs"] }
   ```

4. Run `npx biome-boundaries sync`. It checks the config against your files and writes `boundaries.generated.mjs`.

   ```text
   boundaries.generated.mjs written. shared: 12, features: 48, app: 9. In no layer, so not checked: 3.
   ```

5. Run `sync` before Biome, so it always knows the current files.

   ```json
   { "scripts": { "lint": "biome-boundaries sync && biome check" } }
   ```

You can commit the generated file or ignore it. If you ignore it, run `sync` after installing too, because Biome stops with an error
when the file is missing. `biome-boundaries sync --check` fails if the file is out of date, for a CI that only runs `biome ci`.

## What sync is for

A Biome plugin cannot read files. `sync` gives it what it needs: your file names, tsconfig `paths` and `baseUrl`, `imports` in
package.json, your declared dependencies, the packages of an npm, pnpm, Yarn, Bun or Lerna workspace, and the `exports` of your own package. It also stops, with a message, when a layer matches no files, because
a typo in a folder name would otherwise switch a rule off without anyone noticing.

## Config

| Option | Meaning |
|---|---|
| `layers` | Name to a glob, a list of globs, or `{ files, isolate, allowEmpty }`. A file belongs to the **first** layer that matches, so put the specific ones first. |
| `layers.*.isolate` | `true` keeps the folders of one layer apart: `features/cart` may not import `features/pay`. |
| `layers.*.allowEmpty` | `true` accepts a layer that has no files yet. |
| `rules` | `{ from, allow, deny, kind, message }`. `"*"` means every layer. Later rules win. In one rule `deny` beats `allow`. `kind: "type"` or `"value"` limits a rule to that kind of import. |
| `default` | `"deny"` (default) or `"allow"`, for pairs no rule mentions. Imports inside one layer are always fine. With `isolate`, its folders stay apart whatever the default is, until a rule names that layer in both `from` and `allow`. `"*"` does not count. |
| `typeImports` | `"check"` (default) or `"ignore"`. |
| `aliases` | Aliases that are not in tsconfig, such as Vite's: `{ "@/*": "src/*" }`. They may lead to pictures, styles, or code that git ignores. |
| `external` | Globs for imports that are not part of this project and not in package.json, such as `["$app/**", "@theme/**"]`. |
| `callees` | Other calls treated as imports, besides `require`. For example `["jest.mock"]`. |
| `severity` | `"error"` (default), `"warning"`, `"information"` or `"hint"`. Biome's command line does not print hints; editors show them. |
| `root` | The project folder, relative to the config. Default `"."`. |
| `message` | Text added to each report of a forbidden import. A rule's own `message` takes its place. |

Globs know `**`, `*`, `?` and `{a,b}`. A folder name alone means everything in it. Brackets and parentheses are plain characters, so
`src/app/[id]/(main)/**` works.

Biome loads the config as well, so it can import other JavaScript files but not Node's modules.

Suppress one import with `// biome-ignore lint/plugin/boundary: reason`, or a whole file with `// biome-ignore-all lint/plugin/boundary: reason`
at its top. Files in no layer are not checked at all. `plugins: []` in an override does not switch the plugin off for those files.

## What it checks

`import`, `export ... from`, `import type`, `import x = require()`, `import("...")`, `require("...")` and `import("...").Type`.

An import it cannot trace is reported as well, because skipping it would look like a clean result. That is one that matches no file, no layer, no
dependency in any package.json and no module of Node. Usually it is an alias to add to `aliases`, a package missing from package.json, or
something a framework makes up, which belongs in `external`.

Not checked: computed paths such as `` import(`./${name}`) `` or `require("./" + name)`, npm packages, and imports from files in no layer. Nor are
`require.resolve()`, `new URL("./x", import.meta.url)`, `import.meta.glob()`, `/// <reference path>` and types named in JSDoc comments. In a Vue or
Svelte file only the first script block is checked, and in an Astro file only the part between the `---` lines, because Biome shows plugins nothing else.

## Limits

- **Nested `biome.json` files** drop the plugin for their folder unless they have `"extends": "//"`.
- **Editors** do not notice a new `sync` until `biome.json` is saved or the Biome server restarts.
- **Yarn Plug'n'Play** does not work, because Biome cannot load packages from it. Use `nodeLinker: node-modules`.
- **SvelteKit and others that generate their tsconfig:** run the framework once before `sync`, or its aliases are not known yet.
- **Very large projects:** Biome skips files over 1 MiB and says so. Past about 15,000 source files that is the generated file itself, which
  still works as a plugin. Add `"!boundaries.generated.mjs"` to `files.includes` to silence it.
- **Symbolic links:** a file that Biome is given through a link from outside the project is not checked, and an import that goes through
  a linked folder is not followed.
- **Without git,** `sync` lists every file, the ignored ones too, and says so. Its output then differs from one written where git runs, so
  `sync --check` fails on one of the two machines.
- **Files that git ignores,** such as generated code, are not in the list, so their layer is guessed from the path in the import. With
  layers made of file patterns, such as `src/ui/**/*.tsx`, that guess can be wrong either way. With folder layers, a name with a dot,
  such as `../schema.generated`, is taken for a file, and one without, such as `../generated`, may be a file or a folder. Reached
  through `baseUrl` alone, as `import "generated/client"`, such a file is reported as untraceable: add its folder to `aliases`, such as
  `{ "generated/*": "src/generated/*" }`, and run `sync` after the code is generated.
- **A package of yours that is also on npm:** a folder outside its workspace whose package.json asks for a published version gets the
  published one, so its imports of that name are not checked. A folder that asks with `file:`, `link:` or `workspace:` gets yours.
- **Two packages of one name,** as in two workspaces side by side that each have a `utils`: only the one nearer the top is known.
- **An alias to code that git ignores** must have the folder ignored, as `src/gen/`, not only the files in it, as `src/gen/**/*.ts`.
  Ignore rules count only from the repository's own `.gitignore` files, not a personal global one.
- **A tsconfig path whose fixed part is also an npm package,** such as `"config/*"` next to the `config` package: an import through it
  to a file git ignores is taken for the package and not checked.
- **Package `exports`** are read as TypeScript reads them: conditions in the package's own order, counting `types`, `import` (or `require`
  for `require()` and `import x = require()`), `node` and `default`, plus any in tsconfig's `customConditions`. A bundler that also reads `development` or `browser` may pick another file.
- **Other workspace tools,** such as Rush, are not read. Their packages pass as npm packages. Name them in `aliases` to have them checked.
- **Letter case:** on Windows a path or an import in another case than on disk is matched anyway. On macOS it is not, so `biome check SRC`
  there may match no layer.
- It depends on two things Biome does not document: a plugin may import other JavaScript files, and an error trace shows where the plugin
  is. If either goes away, the plugin stops with an error. It does not pass quietly.
- No rules for npm packages, no Nx tags, and no import of an ESLint config.

## Compared with eslint-plugin-boundaries

On two test projects both report the same imports, apart from these: `import { type A }` counts as a type import here, and ESLint needs extra
parsers for Vue. The tests list every difference.

### Switching

This ESLint config

```js
settings: {
  "boundaries/elements": [
    { type: "shared", pattern: "src/shared" },
    { type: "features", pattern: "src/features/*" },
    { type: "app", pattern: "src/app" },
  ],
},
rules: {
  "boundaries/element-types": ["error", {
    default: "disallow",
    rules: [
      { from: ["*"], allow: ["shared"] },
      { from: ["app"], allow: ["features"] },
    ],
  }],
},
```

is the config in [Setup](#setup). A test checks that both report the same imports, also with the newer `boundaries/dependencies` rule.

| eslint-plugin-boundaries | Here |
|---|---|
| `{ type: "shared", pattern: "src/shared" }` | `shared: "src/shared/**"` |
| `pattern: "src/features/*"`, where each folder is an element of its own | `features: { files: "src/features/*/**", isolate: true }` |
| `disallow` in a rule | `deny` |
| `default: "disallow"` | The default, so leave it out |
| `importKind: "type"`, or `kind: "type"` in `dependency` | `kind: "type"` |
| `boundaries/entry-point` | A layer for the entry files, such as `api: "src/features/*/index.ts"`, above `features` |
| `boundaries/external` | None. Imports of npm packages are not checked |

## About

AI tools were used to write this code. The tests run the real `biome check` on small projects and compare the results with
`eslint-plugin-boundaries` and with TypeScript's own import resolution.

`npm test` runs them. `node bench/run.js` times the plugin, and `node test/lsp.manual.js` tries the language server.
