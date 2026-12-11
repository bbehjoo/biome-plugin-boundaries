# biome-plugin-boundaries (placeholder name, local test build)

Says which folders may import from which, and reports the rest in `biome check`. It does for Biome the main job that
`eslint-plugin-boundaries` and Nx's `enforce-module-boundaries` do for ESLint.

Needs Biome 2.6.2 or later. Biome calls JavaScript plugins a developer preview that can break in any patch release.

## Setup

1. Install the package next to Biome.
2. Add `boundaries.js` beside `biome.json`:

```js
import { boundaries } from "biome-plugin-boundaries-placeholder";
import project from "./boundaries.project.js"; // only if you use step 4

export const boundary = boundaries({
  project,
  layers: {
    api: "src/features/*/index.ts",
    shared: "src/shared/**",
    domain: "src/domain/**",
    infra: ["src/infra/**", "src/**/*.repo.ts"],
    features: { files: "src/features/*/**", isolate: true },
  },
  rules: [
    { from: "*", allow: "shared" },
    { from: "infra", allow: "domain" },
    { from: "domain", allow: "infra", kind: "type" },
    { from: "features", allow: ["domain", "api"] },
  ],
});
```

3. Add it to `biome.json`: `"plugins": ["./boundaries.js"]`
4. Only if you use tsconfig `paths`, package.json `imports` or workspace packages: run `npx biome-boundaries sync`. It
   writes `boundaries.project.js`, because a Biome plugin cannot read JSON files. Commit it, and run
   `npx biome-boundaries sync --check` in CI to catch a stale one.

```text
src/domain/user.ts:3:20  × Layer "domain" may not import layer "infra". Import: "../infra/db".
```

## Config

| Option | Meaning |
|---|---|
| `layers` | Name to glob, list of globs, or `{ files, isolate }`. A file belongs to the **first** layer that matches, so put the specific ones first. `isolate: true` keeps folders of one layer apart: `features/cart` may not import `features/pay`. |
| `rules` | `{ from, allow, deny, kind, message }`. `"*"` means every layer. Later rules win. In one rule `deny` beats `allow`. `kind: "type"` or `"value"` limits a rule to that kind of import. |
| `default` | `"deny"` (default) or `"allow"`, for pairs no rule mentions. Imports inside one layer are always fine. |
| `typeImports` | `"check"` (default) or `"ignore"`. |
| `aliases` | By hand instead of `sync`: `{ "@/*": "src/*" }`. |
| `callees` | Calls treated as imports. Default `["require"]`. For example, add `"jest.mock"`. |
| `severity` | `"error"` (default), `"warning"`, `"information"`, `"hint"`. |
| `root` | Where globs start, relative to this file. Default: this file's folder. |
| `message` | Text added to every report. |

Suppress one import with `// biome-ignore lint/plugin/boundary: reason`, where `boundary` is the name you exported.

## What it sees

Checked: `import`, `export ... from`, `import type`, `import x = require()`, `import("...")`, `require("...")`,
`import("...").Type`, and scripts in `.vue` files. Not checked: computed paths such as `` import(`./${name}`) ``, and
anything outside a layer, including npm packages.

## Limits

- **It works out files from the path alone.** A plugin cannot look at the disk. If `../a` could be `a.ts` or
  `a/index.ts` and these are in different layers, the layer listed first wins. `sync --files` records every source file and makes this
  exact, but has to be run again when files are added.
- **Editors do not notice changes to `boundaries.js`.** Restart the Biome server, or save `biome.json`.
- **The project root comes from an error stack trace**, because Biome gives a plugin no other way to find it. If a Biome release
  hides that path, the plugin stops with an error and an absolute `root` is needed.
- On Biome 2.6.2 to 2.6.4 a crash inside any plugin is only an info message, and the run still passes.
- `biome lint --suppress` covers plugins from 2.6.8. Suppression comments written by hand work on all versions.
- No rules for npm packages, no Nx tags, and no import of an ESLint config.
- Tested on Windows only.

## Development

`npm test` runs the real `biome check` on the fixtures. `node bench/run.js` times it, and `node test/lsp.manual.js` tries
the language server. Findings are in [NOTES.md](NOTES.md).
