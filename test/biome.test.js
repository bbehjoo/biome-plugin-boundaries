import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NAME, biome, check, expected, setup, short, sync } from "./helpers.js";

for (const fixture of ["layered", "monorepo"]) {
  test(`${fixture}: exactly the marked imports are reported`, () => {
    const dir = setup(fixture);
    const s = sync(dir);
    assert.equal(s.status, 0, s.stderr);
    const r = check(dir);
    const want = expected(dir);
    assert.ok(want.length > 5);
    assert.deepEqual(short(r.found), want);
    assert.equal(r.status, 1);
    assert.ok(r.found.every((d) => d.level === "error"));
  });
}

const put = (dir, tree) => {
  for (const [f, text] of Object.entries(tree)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), typeof text === "string" ? text : JSON.stringify(text));
  }
};

/** A throwaway project: domain/a.ts with the given source, infra/db.ts, more files, and the config. */
function project(name, config, source, tree = {}) {
  const dir = setup("tiny", name);
  put(dir, { "boundaries.config.mjs": `export default ${config};\n`, ...tree });
  if (source) put(dir, { "src/domain/a.ts": source });
  return dir;
}
/** The same, after a sync that has to succeed. */
function tiny(...args) {
  const dir = project(...args);
  const s = sync(dir);
  assert.equal(s.status, 0, s.stderr);
  return dir;
}
const LAYERS = `layers: { domain: "src/domain/**", infra: "src/infra/**" }`;
const at = (r) => r.found.map((d) => `${d.line}`);
const refused = (name, config, reason, tree) => {
  const dir = project(name, config, undefined, tree);
  const s = sync(dir);
  assert.equal(s.status, 1, s.stdout);
  assert.match(s.stderr, reason);
  assert.doesNotMatch(s.stderr, /^\s+at /m);
};

test("full message and position", () => {
  const r = check(tiny("message", `{ ${LAYERS} }`));
  assert.deepEqual(r.found, [{ level: "error", file: "src/domain/a.ts", line: 1, col: 20, message: 'Layer "domain" may not import layer "infra". Import: "../infra/db".' }]);
});

test("a clean project passes with exit code 0", () => {
  const r = check(tiny("clean", `{ ${LAYERS}, rules: [{ from: "domain", allow: "infra" }] }`));
  assert.deepEqual(r.found, []);
  assert.equal(r.status, 0, r.out);
});

test("default allow reports only what a rule denies", () => {
  assert.equal(check(tiny("allow", `{ ${LAYERS}, default: "allow" }`)).status, 0);
  const r = check(tiny("allow-deny", `{ ${LAYERS}, default: "allow", rules: [{ from: "domain", deny: "infra" }] }`));
  assert.deepEqual(at(r), ["1"]);
  assert.equal(r.status, 1);
});

const TYPES = `import type { Db } from "../infra/db";
import { type Db as B } from "../infra/db";
import { db } from "../infra/db";
export type { Db as C } from "../infra/db";
export type D = import("../infra/db").Db | Db | B;
export default db;
`;
test("type-only imports: checked by default, or ignored", () => {
  assert.deepEqual(at(check(tiny("types-check", `{ ${LAYERS} }`, TYPES))), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(at(check(tiny("types-ignore", `{ ${LAYERS}, typeImports: "ignore" }`, TYPES))), ["3"]);
});

test("severity warning does not fail the run", () => {
  const r = check(tiny("warn", `{ ${LAYERS}, severity: "warning" }`));
  assert.deepEqual(r.found.map((d) => d.level), ["warning"]);
  assert.equal(r.status, 0);
});

test("without the generated file the run fails", () => {
  const dir = project("not-synced", `{ ${LAYERS} }`);
  const r = check(dir);
  assert.equal(r.status, 1);
  assert.match(r.out, /boundaries\.generated\.mjs|module not found|plugin/i);
});

test("aliases can be written by hand, and an unknown one fails the run", () => {
  const source = `import { db } from "@/infra/db";\nexport default db;\n`;
  assert.deepEqual(at(check(tiny("alias", `{ ${LAYERS}, aliases: { "@/*": "src/*" } }`, source))), ["1"]);
  const r = check(tiny("alias-missing", `{ ${LAYERS} }`, source));
  assert.equal(r.status, 1);
  assert.match(r.found[0].message, /^Boundaries cannot tell where "@\/infra\/db" leads, so it was not checked/);
});

test("config mistakes stop sync and say why", () => {
  for (const [name, config, reason] of [
    ["bad-layer", `{ ${LAYERS}, rules: [{ from: "domian", allow: "infra" }] }`, /unknown layer "domian"/],
    ["bad-key", `{ ${LAYERS}, rulez: [] }`, /unknown option "rulez"/],
    ["no-layers", `{}`, /define at least one layer/],
    ["bad-severity", `{ ${LAYERS}, severity: "warn" }`, /severity must be one of error, warning/],
    ["bad-isolate", `{ layers: { domain: { files: "src/*/**", isolate: "true" } } }`, /isolate must be true or false/],
    ["typo", `{ layers: { domain: "src/domian/**" } }`, /Layer "domain": no file matches "src\/domian\/\*\*"/],
    ["typo-in-list", `{ layers: { domain: ["src/domain/**", "src/domian/**"] } }`, /no file matches "src\/domian\/\*\*"/],
    ["shadowed", `{ layers: { all: "src/**", domain: "src/domain/**" } }`, /"domain": every file it matches already belongs to a layer above/],
    ["slash", `{ layers: { domain: "/src/domain/**" } }`, /starts with a slash/],
    ["backslash", `{ layers: { domain: "src\\\\domain\\\\**" } }`, /has a backslash/],
    ["negated", `{ layers: { domain: "!src/domain/**" } }`, /not supported/],
    ["isolate-flat", `{ layers: { domain: { files: "src/domain/**", isolate: true } } }`, /isolate needs a glob with one folder per part/],
    ["wrong-root", `{ root: "src", ${LAYERS} }`, /no file matches/],
    ["missing-root", `{ root: "nope", ${LAYERS} }`, /is not a folder/],
    ["root-file", `{ root: "package.json", ${LAYERS} }`, /is not a folder/],
    ["rules-object", `{ ${LAYERS}, rules: { from: "domain", allow: "infra" } }`, /rules must be a list/],
    ["rules-null", `{ ${LAYERS}, rules: [null] }`, /rules\[0\] must be an object/],
    ["callees-string", `{ ${LAYERS}, callees: "jest.mock" }`, /callees must be a list/],
    ["layers-list", `{ layers: ["src/domain/**"] }`, /layers must be an object/],
    ["message-object", `{ ${LAYERS}, message: {} }`, /message must be text/],
    ["syntax", `{ layers: `, /Could not load/],
  ]) refused(name, config, reason);
});

test("a layer may be empty on purpose, and a folder name alone means everything in it", () => {
  const dir = tiny("empty-ok", `{ layers: { domain: "src/domain", infra: "./src/infra/", later: { files: "src/later/**", allowEmpty: true } } }`);
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("router folders with brackets and parentheses", () => {
  const dir = tiny("router", `{ layers: { page: "src/app/[id]/(main)/**", infra: "src/infra/**" } }`, undefined, { "src/app/[id]/(main)/page.ts": `import { db } from "../../../infra/db";\nexport default db;\n` });
  assert.deepEqual(check(dir).found.map((d) => d.file), ["src/app/[id]/(main)/page.ts"]);
});

test("isolate with the wildcard anywhere before the last part", () => {
  const tree = { "libs/a/features/x/one.ts": `import "../y/two";\nimport "./three";\n`, "libs/a/features/x/three.ts": "", "libs/a/features/y/two.ts": "", "libs/b/features/x/four.ts": `import "../../../a/features/x/one";\n` };
  for (const [name, glob] of [["iso-1", "**/features/*/**"], ["iso-2", "libs/*/features/*/**"]]) {
    const r = check(tiny(name, `{ layers: { features: { files: "${glob}", isolate: true } } }`, undefined, tree));
    assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`).sort(), ["libs/a/features/x/one.ts:1", "libs/b/features/x/four.ts:1"]);
  }
});

test("config in a subfolder with a relative root", () => {
  const dir = project("subfolder", `{ ${LAYERS} }`);
  rmSync(path.join(dir, "boundaries.config.mjs"));
  put(dir, { "config/boundaries.config.mjs": `export default { root: "..", ${LAYERS} };\n` });
  const s = sync(dir, "--config", "config/boundaries.config.mjs");
  assert.equal(s.status, 0, s.stderr);
  put(dir, { "biome.json": readFileSync(path.join(dir, "biome.json"), "utf8").replace("./boundaries", "./config/boundaries") });
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("biome run from a subfolder", () => {
  const dir = tiny("cwd", `{ ${LAYERS} }`);
  assert.deepEqual(at(check(path.join(dir, "src"))), ["1"]);
});

test("a package.json with type commonjs", () => {
  const dir = tiny("commonjs", `{ ${LAYERS} }`, undefined, { "package.json": { name: "x", type: "commonjs" } });
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("package linked into node_modules, as pnpm does", () => {
  const dir = tiny("linked", `{ ${LAYERS} }`);
  const pkg = path.join(dir, "node_modules", NAME);
  const store = path.join(dir, "node_modules/.store/pkg");
  mkdirSync(path.dirname(store), { recursive: true });
  renameSync(pkg, store);
  symlinkSync(store, pkg, "junction");
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("a file and a folder of the same name are told apart", () => {
  const source = `import { x } from "../thing";\nexport default x;\n`;
  const config = `{ layers: { domain: "src/domain/**", open: "src/thing.ts", closed: { files: "src/thing/**", allowEmpty: true } }, rules: [{ from: "domain", allow: "open" }] }`;
  assert.deepEqual(check(tiny("same-name-1", config.replace('"src/thing.ts"', '{ files: "src/thing.ts", allowEmpty: true }'), source, { "src/thing/index.ts": "export const x = 1;\n" })).found.length, 1);
  assert.deepEqual(check(tiny("same-name-2", config, source, { "src/thing.ts": "export const x = 1;\n" })).found, []);
});

test("a file made after the last sync is still checked", () => {
  const dir = tiny("new-file", `{ ${LAYERS}, aliases: { "@/*": ["src/*", "generated/*"] } }`, `import "../infra/new";\nimport "@/infra/newer";\n`);
  put(dir, { "src/infra/new.ts": "" });
  assert.deepEqual(at(check(dir)), ["1", "2"]);
});

const UI = { "package.json": { name: "root", private: true, workspaces: ["packages/*"] }, "packages/ui/package.json": { name: "@acme/ui", exports: { ".": "./src/index.ts", "./parts/*": "./src/components/*.ts" } }, "packages/ui/src/index.ts": "", "packages/ui/src/components/button.ts": "", "packages/ui/src/internal/secret.ts": "" };
test("reaching into the internals of a workspace package", () => {
  const source = `import "@acme/ui";\nimport "@acme/ui/parts/button";\nimport "@acme/ui/src/internal/secret";\nimport "@acme/ui/internal/secret";\n`;
  const config = `{ layers: { internal: "packages/*/src/internal/**", parts: "packages/ui/src/components/**", ui: "packages/ui/**", domain: "src/domain/**" }, rules: [{ from: "domain", allow: "ui" }] }`;
  const r = check(tiny("internals", config, source, UI));
  assert.deepEqual(r.found.map((d) => `${d.line} ${/layer "(\w+)"\. Import/.exec(d.message)[1]}`), ["2 parts", "3 internal", "4 internal"]);
});

test("npm packages and Node modules are never taken for project files", () => {
  const source = `import "react";\nimport "node:fs";\nimport "lodash/get";\nimport "@scope/pkg";\nimport "infra/db";\n`;
  const config = `{ layers: { domain: "src/domain/**", app: "src/**" } }`;
  for (const [name, options] of [["base-url", { baseUrl: "src" }], ["star", { baseUrl: "src", paths: { "*": ["./*", "./types/*"] } }]]) {
    const r = check(tiny(name, config, source, { "tsconfig.json": { compilerOptions: options }, "fixtures/react/package.json": { name: "react" }, "package.json": { dependencies: { react: "*", "@types/lodash": "*" }, devDependencies: { "@types/scope__pkg": "*" } } }));
    assert.deepEqual(at(r), ["5"], name);
  }
});

test("a catch-all path does not hide workspace packages", () => {
  const r = check(tiny("star-hides", `{ layers: { ui: "packages/ui/**", domain: "src/domain/**" } }`, `import "@acme/ui";\n`, { ...UI, "tsconfig.json": { compilerOptions: { paths: { "*": ["./types/*"] } } } }));
  assert.deepEqual(at(r), ["1"]);
});

test("biome check accepts the generated file, and formatting leaves it alone", () => {
  const dir = tiny("format", `{ ${LAYERS}, default: "allow" }`);
  put(dir, { "biome.json": { plugins: ["./boundaries.generated.mjs"] } });
  biome(dir, "check", "--write");
  assert.doesNotMatch(biome(dir, "check").out, /generated\.mjs/);
  assert.equal(sync(dir, "--check").status, 0);
});

test("biome lint --suppress writes a comment that works", (t) => {
  if (/2\.6\.[2-7]$/m.test(biome(".", "--version").out.trim())) return t.skip("covers plugins from 2.6.8");
  const dir = tiny("suppress", `{ ${LAYERS} }`);
  biome(dir, "lint", "--suppress", "--reason=known");
  const text = readFileSync(path.join(dir, "src/domain/a.ts"), "utf8");
  assert.match(text, /biome-ignore lint\/plugin.*: known/);
  assert.deepEqual(check(dir).found, []);
});

const untraced = (r) => r.found.filter((d) => d.message.startsWith("Boundaries cannot tell")).map((d) => /"(.+?)" leads/.exec(d.message)[1]);

test("an import nothing accounts for is reported, unless it is listed as external", () => {
  const source = `import "left-pad";\nimport "virtual:pwa";\nimport "fs/promises";\nimport "https://esm.sh/x";\nimport "$app/stores";\nimport "./gone";\nimport "raw-loader!../infra/db";\n`;
  const r = check(tiny("untraced", `{ ${LAYERS}, external: ["$app/**"] }`, source));
  assert.deepEqual(untraced(r), ["left-pad"]);
  assert.deepEqual(at(r), ["1", "7"]);
  assert.equal(r.status, 1);
});

test("a nested folder keeps the aliases of the root", () => {
  const source = `import "@app/infra/db";\n`;
  const root = { "tsconfig.json": { compilerOptions: { paths: { "@app/*": ["./src/*"] } } } };
  for (const [name, extra] of [["nested-build", { "src/domain/tsconfig.build.json": {} }], ["nested-imports", { "src/domain/package.json": { imports: { "#x": "./a.ts" } } }]]) {
    assert.deepEqual(at(check(tiny(name, `{ ${LAYERS} }`, source, { ...root, ...extra }))), ["1"], name);
  }
});

test("aliases that lead nowhere", () => {
  refused("dead-alias", `{ ${LAYERS}, aliases: { "@/*": "scr/*" } }`, /Alias "@\/\*": no file that git lists lies under "scr\/\*", and git does not ignore it either/);
  const r = check(tiny("dead-paths", `{ ${LAYERS} }`, `import "@/infra/db";\nimport "#app/infra/db.js";\nimport "$lib/x";\n`, { "tsconfig.json": { extends: "./.svelte-kit/tsconfig.json", compilerOptions: { paths: { "@/*": ["./scr/*"] } } }, "package.json": { imports: { "#app/*": "./dist/*" } } }));
  assert.deepEqual(untraced(r), ["@/infra/db", "#app/infra/db.js", "$lib/x"]);
});

test("an alias to files that git ignores is not a typo", () => {
  const r = check(tiny("generated", `{ ${LAYERS} }`, `import "@/generated/client";\n`, { "tsconfig.json": { compilerOptions: { paths: { "@/*": ["./src/*"] } } } }));
  assert.deepEqual(r.found, []);
});

test("a package that imports itself by name", () => {
  const source = `import "tiny/infra/db";\nimport "tiny";\nimport "tiny/nowhere";\n`;
  const pkg = { name: "tiny", type: "module", exports: { ".": "./src/domain/a.ts", "./infra/*": "./src/infra/*.ts" } };
  const r = check(tiny("self", `{ ${LAYERS} }`, source, { "package.json": pkg }));
  assert.deepEqual(r.found.map((d) => `${d.line} ${d.message.slice(0, 26)}`), ['1 Layer "domain" may not imp', "3 Boundaries cannot tell whe"]);
  // Without "exports" Node does not let a package import itself, so the name is somebody else's.
  const none = check(tiny("self-none", `{ ${LAYERS} }`, `import "tiny/infra/db";\n`, { "package.json": { name: "tiny", type: "module" } }));
  assert.deepEqual(untraced(none), ["tiny/infra/db"]);
});

test("a path typed in another case on Windows", { skip: process.platform !== "win32" }, () => {
  const dir = tiny("case", `{ ${LAYERS} }`);
  assert.deepEqual(at(check(dir, "SRC")), ["1"]);
  assert.deepEqual(at(check(dir, "src/DOMAIN/A.ts")), ["1"]);
  assert.deepEqual(at(check(tiny("case-import", `{ ${LAYERS} }`, `import "../Infra/DB";\n`))), ["1"]);
});

test("a workspace package whose source cannot be found", () => {
  const r = check(tiny("no-entry", `{ layers: { domain: "src/domain/**", db: "packages/db/lib/**" } }`, `import "@acme/db";\n`, { "package.json": { workspaces: ["packages/*"] }, "packages/db/package.json": { name: "@acme/db", main: "dist/main.js" }, "packages/db/lib/entry.ts": "" }));
  assert.deepEqual(untraced(r), ["@acme/db"]);
});

test("references to configs in another folder", () => {
  const r = check(tiny("references", `{ ${LAYERS} }`, `import "@/infra/db";\n`, { "tsconfig.json": { references: [{ path: "./config/tsconfig.app.json" }] }, "config/tsconfig.app.json": { compilerOptions: { paths: { "@/*": ["../src/*"] } } } }));
  assert.deepEqual(r.found.map((d) => d.message), ['Layer "domain" may not import layer "infra". Import: "@/infra/db".']);
});

test("a glob for direct children says what it leaves out", () => {
  const dir = project("children", `{ layers: { domain: "src/domain/*", infra: "src/infra/**" } }`, undefined, { "src/domain/deep/b.ts": "" });
  assert.match(sync(dir).stderr, /note: "src\/domain\/\*" does not reach 1 file in folders below it.*Use "src\/domain\/\*\*"/);
});

test("isolate keeps the kinds of folder inside one part together", () => {
  const tree = { "src/features/cart/ui/a.ts": `import "../model/b";\nimport "../../pay/model/c";\n`, "src/features/cart/model/b.ts": "", "src/features/pay/model/c.ts": "", "src/one/a.ts": `import "../two/b";\n`, "src/two/b.ts": "" };
  const r = check(tiny("isolate-braces", `{ layers: { features: { files: "src/features/*/{ui,model}/**", isolate: true }, named: { files: "src/{one,two}/**", isolate: true } } }`, undefined, tree));
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`).sort(), ["src/features/cart/ui/a.ts:2", "src/one/a.ts:1"]);
});

test("local packages that the top package.json does not list as workspaces", () => {
  const config = `{ layers: { domain: "**/src/domain/**", db: "**/packages/db/**" } }`;
  const db = (dir) => ({ [`${dir}packages/db/package.json`]: { name: "@acme/db", main: "index.js" }, [`${dir}packages/db/index.js`]: "" });
  // A workspace below the top serves the files inside it. For the others the name is whatever their own package.json says.
  const web = { ...db("web/"), "package.json": { dependencies: { "@acme/db": "1.0.0" } }, "web/src/domain/x.ts": `import "@acme/db";\nimport "@acme/db/nowhere";\n` };
  for (const [name, tree] of [
    ["nested-workspace", { ...web, "web/package.json": { workspaces: ["packages/*"], dependencies: { "@acme/db": "*" } } }],
    ["nested-pnpm", { ...web, "web/package.json": { dependencies: { "@acme/db": "*" } }, "web/pnpm-workspace.yaml": "packages:\n  - packages/*\n" }],
  ]) {
    const r = check(tiny(name, config, `import "@acme/db";\n`, tree));
    assert.deepEqual(r.found.map((d) => `${d.file}:${d.line} ${d.message.slice(0, 22)}`), ['web/src/domain/x.ts:1 Layer "domain" may not', 'web/src/domain/x.ts:2 Layer "domain" may not'], name);
  }
  for (const [name, tree] of [
    ["file-dependency", { ...db(""), "package.json": { dependencies: { "@acme/db": "file:./packages/db" } } }],
    ["workspace-protocol", { ...db(""), "package.json": { dependencies: { "@acme/db": "workspace:*" } } }],
    ["lerna", { ...db(""), "lerna.json": { version: "1.0.0" }, "package.json": { dependencies: { "@acme/db": "1.0.0" } } }],
    ["lerna-list", { ...db("libs/"), "lerna.json": { packages: ["libs/packages/*"] }, "package.json": { dependencies: { "@acme/db": "1.0.0" } } }],
  ]) assert.deepEqual(check(tiny(name, config, `import "@acme/db";\n`, tree)).found.map((d) => d.message), ['Layer "domain" may not import layer "db". Import: "@acme/db".'], name);
  // A second name for the same package, as npm and pnpm aliases give it.
  // A second name for the same package, as a pnpm alias gives it. An "npm:" alias is the published copy, so not ours.
  for (const [name, version, lines] of [["alias-workspace", "workspace:@acme/db@*", ["1"]], ["alias-npm", "npm:@acme/db@1.4.0", []]]) {
    const tree = { ...db(""), "package.json": { workspaces: ["packages/*"], dependencies: { bee: version } } };
    assert.deepEqual(at(check(tiny(name, config, `import "bee";\n`, tree))), lines, name);
  }
});

test("a package is seen from every folder that asks for it, and from folders that say nothing", () => {
  const config = `{ layers: { app: "{apps,e2e,scripts,webapp/apps,webapp/packages/ui}/**", db: "**/packages/db/**" } }`;
  const db = (dir) => ({ [`${dir}packages/db/package.json`]: { name: "@acme/db", main: "index.js" }, [`${dir}packages/db/index.js`]: "" });
  const use = (dir, version) => ({ [`${dir}/package.json`]: { dependencies: version ? { "@acme/db": version } : {} }, [`${dir}/x.ts`]: `import "@acme/db";\n` });
  for (const [name, tree, files] of [
    ["links-only", { ...db(""), ...use("apps/a", "file:../../packages/db"), ...use("apps/b", "link:../../packages/db"), ...use("e2e", "file:../packages/db") }, ["apps/a/x.ts", "apps/b/x.ts", "e2e/x.ts"]],
    ["sub-workspace-and-link", { ...db("webapp/"), "webapp/package.json": { workspaces: ["packages/*", "apps/*"] }, ...use("webapp/apps/a", "*"), ...use("e2e", "file:../webapp/packages/db") }, ["e2e/x.ts", "webapp/apps/a/x.ts"]],
    ["protocol-and-scripts", { ...db(""), ...use("apps/a", "workspace:*"), "scripts/x.ts": `import "@acme/db";\n` }, ["apps/a/x.ts", "scripts/x.ts"]],
    // The package.json files that ask come after the package in the list of files, and before it.
    ["asker-sorts-later", { ...db("webapp/"), "package.json": { dependencies: { "@acme/db": "^0.9.0" } }, "webapp/package.json": { workspaces: ["packages/*", "apps/*"] }, ...use("webapp/apps/a", "*"), ...use("webapp/packages/ui", "*"), "webapp/packages/ui/package.json": { name: "@acme/ui", dependencies: { "@acme/db": "*" } } }, ["webapp/apps/a/x.ts", "webapp/packages/ui/x.ts"]],
    ["peer-range-is-not-an-asker", { ...db(""), ...use("apps/a", "file:../../packages/db"), ...use("apps/plugin", ""), "apps/plugin/package.json": { peerDependencies: { "@acme/db": "^1.0.0" } } }, ["apps/a/x.ts", "apps/plugin/x.ts"]],
    ["nearest-asker-decides", { ...db("webapp/"), "webapp/package.json": { workspaces: ["packages/*", "apps/*"] }, ...use("webapp/apps/a", "*"), ...use("e2e", "1.0.0"), ...use("e2e/local", "file:../../webapp/packages/db") }, ["e2e/local/x.ts", "webapp/apps/a/x.ts"]],
  ]) assert.deepEqual(check(tiny(name, config, undefined, tree)).found.map((d) => d.file).sort(), files, name);
});

test("a tsconfig path that finds no file leaves a package of that name to npm", () => {
  const tree = {
    "tsconfig.json": { compilerOptions: { paths: { "@acme/*": ["libs/*/src/index.ts"], "utils/*": ["libs/utils/src/*"] } } },
    "package.json": { dependencies: { "@acme/design-system": "1.0.0", utils: "1.0.0" } },
    "libs/domain/src/index.ts": `import "@acme/design-system";\nimport "utils/strings";\nimport "@acme/ui";\nimport "@acme/nothing";\n`,
    "libs/ui/src/index.ts": "",
  };
  const r = check(tiny("alias-npm-name", `{ layers: { libs: { files: "libs/*/**", isolate: true } } }`, undefined, tree));
  assert.deepEqual(r.found.map((d) => `${d.line} ${d.message.slice(0, 24)}`), ['3 Layer "libs" (libs/domai', '4 Layer "libs" (libs/domai']);
});

test("the npm fallback needs the package listed above the file, and no project folder where the path leads", () => {
  // A fixture or an example that lists the name says nothing about the file being checked.
  const config = { "tsconfig.json": { compilerOptions: { paths: { "config/*": ["./src/config/*"] } } }, "src/config/settings.ts": "", ".gitignore": "src/config/generated/\n", "test/fixtures/old/package.json": { dependencies: { config: "3" } } };
  const layers = `{ layers: { domain: "src/domain/**", cfg: "src/config/**" } }`;
  assert.deepEqual(at(check(tiny("fallback-fixture", layers, `import "config/generated/env";\n`, config))), ["1"]);
  // A barrel that git ignores, in a folder that is there: the project's own, though an example asks npm for the name.
  const nx = { "tsconfig.json": { compilerOptions: { paths: { "@acme/*": ["libs/*/src/index.ts"] } } }, ".gitignore": "libs/api/src/index.ts\n", "libs/api/src/client.ts": "", "libs/domain/src/a.ts": `import "@acme/api";\n`, "examples/demo/package.json": { dependencies: { "@acme/api": "^1.0.0" } }, "package.json": { dependencies: { "@acme/api": "^1.0.0" } } };
  assert.deepEqual(check(tiny("fallback-barrel", `{ layers: { libs: { files: "libs/*/**", isolate: true } } }`, undefined, nx)).found.map((d) => d.file), ["libs/domain/src/a.ts"]);
});

test('"*" in a rule does not join the folders of an isolated layer', () => {
  const tree = { "src/entities/user/a.ts": `import "../post/b";\n`, "src/entities/post/b.ts": "", "src/features/x/a.ts": `import "../y/b";\n`, "src/features/y/b.ts": "", "src/app/a.ts": "" };
  const layers = `layers: { entities: { files: "src/entities/*/**", isolate: true }, features: { files: "src/features/*/**", isolate: true }, app: "src/app/**" }`;
  const files = (rules) => check(tiny(`star-${rules.length}`, `{ ${layers}, rules: ${rules} }`, undefined, tree)).found.map((d) => d.file);
  assert.deepEqual(files(`[{ from: "*", allow: "entities" }, { from: "features", allow: "*", deny: "app" }]`), ["src/entities/user/a.ts", "src/features/x/a.ts"]);
  assert.deepEqual(files(`[{ from: "entities", allow: "entities" }]`), ["src/features/x/a.ts"]);
  // Later rules win, "*" included, when they deny.
  assert.deepEqual(files(`[{ from: "entities", allow: "entities" }, { from: "entities", deny: "*" }]`), ["src/entities/user/a.ts", "src/features/x/a.ts"]);
  assert.deepEqual(files(`[{ from: "entities", allow: "entities" }, { from: "*", deny: "entities" }, {}]`.replace(", {}", "")), ["src/entities/user/a.ts", "src/features/x/a.ts"]);
});

test("aliases to pictures, styles and generated code", () => {
  const tree = { "src/assets/logo.svg": "<svg/>", "src/theme.css": "", ".gitignore": "src/generated/\n", "src/generated/client.ts": "" };
  const source = `import "@assets/logo.svg";\nimport "@theme";\nimport "@gen/client";\n`;
  const aliases = `aliases: { "@assets/*": "src/assets/*", "@theme": "src/theme.css", "@gen/*": "src/generated/*" }`;
  const quiet = tiny("alias-assets", `{ ${LAYERS}, ${aliases} }`, source, tree);
  assert.match(sync(quiet).stderr, /note: Alias "@gen\/\*": no file that git lists/);
  assert.deepEqual(check(quiet).found, []);
  // With layers of their own, the same imports are checked.
  const layered = `{ ${LAYERS.slice(0, -2)}, assets: "src/assets", gen: { files: "src/generated/**", allowEmpty: true } }, ${aliases} }`;
  assert.deepEqual(at(check(tiny("alias-assets-layered", layered, source, tree))), ["1", "3"]);
});

test("tsconfig paths and package.json imports into code that git ignores", () => {
  // Panda's styled-system, Prisma's client: generated, ignored, part of the project. Before and after it is generated.
  const tree = { ".gitignore": "styled-system/\ngen/\n", "package.json": { name: "tiny", type: "module", imports: { "#styled-system/*": "./styled-system/*" } }, "tsconfig.json": { compilerOptions: { paths: { "@gen/*": ["./gen/*"] } } } };
  const source = `import "#styled-system/css";\nimport "@gen/client";\n`;
  assert.deepEqual(check(tiny("ignored-before", `{ ${LAYERS} }`, source, tree)).found, []);
  assert.deepEqual(check(tiny("ignored-after", `{ ${LAYERS} }`, source, { ...tree, "styled-system/css/index.mjs": "", "gen/client.ts": "" })).found, []);
  // The same alias to a folder git does not ignore is a typo, and stays reported.
  const typo = check(tiny("ignored-typo", `{ ${LAYERS} }`, source, { ...tree, ".gitignore": "" }));
  assert.deepEqual(untraced(typo), ["#styled-system/css", "@gen/client"]);
});

test("an import of a folder goes to its index, not to a file of the same name beside it", () => {
  const tree = { "src/domain.ts": "export const legacy = 1;\n", "src/domain/index.ts": `import "../infra";\n`, "src/infra/index.ts": `import "../domain/";\nimport "..";\n`, "src/index.ts": "", "src/ui.ts": "", "src/ui/button.ts": `import "./";\nimport ".";\n`, "src/ui/index.ts": "" };
  const r = check(tiny("folder-spec", `{ layers: { domain: "src/domain", infra: "src/infra", ui: "src/ui", top: "src/*.ts" }, rules: [{ from: ["domain", "infra"], allow: "top" }] }`, undefined, tree));
  // src/domain/a.ts is the fixture's own import of infra.
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`).sort(), ["src/domain/a.ts:1", "src/domain/index.ts:1", "src/infra/index.ts:1"]);
});

test("a file that git ignores is not taken for a folder", () => {
  const tree = { ".gitignore": "*.generated.ts\n", "src/features/graphql.generated.ts": "", "src/features/cart/index.ts": `import type { Q } from "../graphql.generated";\nimport "../pay";\n`, "src/features/pay/index.ts": "" };
  const r = check(tiny("ignored-file", `{ layers: { features: { files: "src/features/*/**", isolate: true } } }`, undefined, tree));
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`), ["src/features/cart/index.ts:2"]);
});

test("an ignored folder imported by its bare name is still checked", () => {
  const tree = { ".gitignore": "src/generated/\n", "src/generated/index.ts": "", "src/ui/button.ts": `import "../generated";\n` };
  const r = check(tiny("ignored-folder", `{ layers: { ui: "src/ui", generated: { files: "src/generated", allowEmpty: true }, domain: "src/domain", infra: "src/infra" }, rules: [{ from: "domain", allow: "infra" }] }`, undefined, tree));
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`), ["src/ui/button.ts:1"]);
});

test("require() and import x = require() take the require condition", () => {
  const tree = {
    "package.json": { name: "root", private: true, workspaces: ["packages/*"] },
    "packages/lib/package.json": { name: "@ws/lib", exports: { ".": { import: "./src/esm.ts", require: "./src/cjs.ts" } } },
    "packages/lib/src/esm.ts": "", "packages/lib/src/cjs.ts": "",
    "src/app.ts": `import a = require("@ws/lib");\nconst b = require("@ws/lib");\nimport c from "@ws/lib";\nconst d = import("@ws/lib");\n`,
  };
  const r = check(tiny("require-condition", `{ layers: { esm: "packages/lib/src/esm.ts", cjs: "packages/lib/src/cjs.ts", app: "src/*.ts", domain: "src/domain", infra: "src/infra" }, rules: [{ from: "app", allow: "esm" }, { from: "domain", allow: "infra" }] }`, undefined, tree));
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`), ["src/app.ts:1", "src/app.ts:2"]);
});

test("export conditions are taken in the package's own order, as TypeScript does", () => {
  const tree = {
    "package.json": { name: "root", private: true, workspaces: ["packages/*"] },
    "packages/alpha/package.json": { name: "@ws/alpha", exports: { ".": { import: "./src/util.ts", types: "./src/index.ts" }, "./pay": { development: "./src/pay/index.ts", default: "./src/index.ts" } } },
    "packages/alpha/src/util.ts": "", "packages/alpha/src/index.ts": "", "packages/alpha/src/pay/index.ts": "",
    "src/domain/a.ts": `import "@ws/alpha";\nimport "@ws/alpha/pay";\n`,
  };
  const layers = `{ layers: { domain: "src/domain/**", util: "packages/alpha/src/util.ts", pay: "packages/alpha/src/pay/**", alpha: "packages/alpha/**" }, rules: [{ from: "domain", allow: "alpha" }] }`;
  assert.deepEqual(check(tiny("conditions", layers, undefined, tree)).found.map((d) => `${d.line} ${/layer "(\w+)"\./.exec(d.message)?.[1]}`), ["1 util"]);
  // A condition named in tsconfig's customConditions counts, in the package's order.
  const custom = { ...tree, "tsconfig.json": { compilerOptions: { customConditions: ["development"] } } };
  assert.deepEqual(check(tiny("conditions-custom", layers, undefined, custom)).found.map((d) => `${d.line} ${/layer "(\w+)"\./.exec(d.message)?.[1]}`), ["1 util", "2 pay"]);
});

test("TypeScript's extensions come first, and a folder before other kinds of file", () => {
  const tree = { "src/infra/util.mts": "", "src/infra/util.js": "", "src/data.json": "{}", "src/data/index.ts": "" };
  const r = check(tiny("ext-order", `{ layers: { domain: "src/domain/**", js: "src/infra/util.js", mts: "src/infra/util.mts", folder: "src/data/**", json: "src/data.json" }, default: "allow", rules: [{ from: "domain", deny: ["js", "folder"] }] }`, `import "../infra/util";\nimport "../data";\n`, tree));
  assert.deepEqual(at(r), ["1", "2"]);
});

test("a folder name with a dot in it", () => {
  const tree = { "src/v1.2/a.ts": "", ".storybook/main.ts": "" };
  const r = check(tiny("dotted", `{ layers: { domain: "src/domain", v12: "src/v1.2", storybook: ".storybook" } }`, `import "../v1.2/a";\n`, tree));
  assert.deepEqual(at(r), ["1"]);
});

test("parentheses around the path, and an alias that is not a path", () => {
  assert.deepEqual(at(check(tiny("parens", `{ ${LAYERS} }`, `import(("../infra/db"));\nrequire( ("../infra/db") );\n`))), ["1", "2"]);
  refused("alias-prefix-typo", `{ ${LAYERS}, aliases: { "@infra": "src/infr" } }`, /Alias "@infra": no file that git lists lies under "src\/infr"/);
  refused("alias-number", `{ ${LAYERS}, aliases: { "@/*": ["src/*", 5] } }`, /"@\/\*" must lead to a path/);
});

test("a fixture's own workspace does not take over a dependency of the project", () => {
  const fixture = "test/fixtures/mono/";
  for (const [name, extra] of [
    ["fixture-protocol", { [`${fixture}packages/app/package.json`]: { name: "app", dependencies: { react: "workspace:*" } } }],
    ["fixture-workspaces", { [`${fixture}package.json`]: { workspaces: ["packages/*"] } }],
    ["fixture-lerna", { [`${fixture}lerna.json`]: { version: "1.0.0" } }],
    ["fixture-before-asker", { [`${fixture}package.json`]: { workspaces: ["packages/*"] }, "package.json": {}, "src/package.json": { dependencies: { react: "^19" } } }],
  ]) {
    const tree = { "package.json": { dependencies: { react: "^19" } }, [`${fixture}packages/react/package.json`]: { name: "react" }, [`${fixture}packages/react/index.js`]: "", ...extra };
    const r = check(tiny(name, `{ layers: { domain: "src/domain/**", fixtures: "test/fixtures/**" } }`, `import "react";\n`, tree));
    assert.deepEqual(r.found, [], name);
  }
});

test("half-typed imports are left to Biome's own syntax errors", () => {
  for (const [i, source] of ["type T = import", "let x: import", "function f(a: import", "const a = import(", "const b = require(", "import x from", 'export * from "'].entries()) {
    const r = check(tiny(`half-${i}`, `{ ${LAYERS} }`, `import "../infra/db";\n${source}\n`));
    assert.doesNotMatch(r.out, /errored|Please report/, source);
    assert.deepEqual(at(r), ["1"], source);
  }
});

test("isolate holds when the default is allow, until a rule joins the folders", () => {
  const tree = { "src/features/cart/index.ts": `import "../pay/secret";\n`, "src/features/pay/secret.ts": "" };
  const layers = `layers: { features: { files: "src/features/*/**", isolate: true } }`;
  assert.deepEqual(check(tiny("iso-allow", `{ ${layers}, default: "allow" }`, undefined, tree)).found.map((d) => d.file), ["src/features/cart/index.ts"]);
  assert.deepEqual(check(tiny("iso-joined", `{ ${layers}, rules: [{ from: "features", allow: "features" }] }`, undefined, tree)).found, []);
});

test("callees add to require, and a string joined from parts is not a path", () => {
  const source = `const a = require("../infra/db");\njest\n  .mock("../infra/db");\nrequire("../infra/" + a + "/db");\nt("hello");\n`;
  assert.deepEqual(at(check(tiny("callees", `{ ${LAYERS}, callees: ["jest.mock"] }`, source))), ["1", "3"]);
});

test("a stylesheet or a picture is not mistaken for code", () => {
  const tree = { "src/ui/button.tsx": "", "src/ui/theme.css": "", "src/ui/icon.svg": "", "src/logic/calc.ts": `import "../ui/theme.css";\nimport "../ui/icon.svg";\nimport "../ui/button";\n` };
  assert.deepEqual(at(check(tiny("assets", `{ layers: { ui: "src/ui/**/*.tsx", logic: "src/logic/**/*.ts" } }`, undefined, tree))), ["3"]);
  // A layer of only pictures is still a layer.
  const r = check(tiny("pictures", `{ layers: { assets: "src/assets/**", domain: "src/domain/**" } }`, `import "../assets/logo.svg";\n`, { "src/assets/logo.svg": "" }));
  assert.deepEqual(at(r), ["1"]);
});

test("ignored type imports are not reported as untraceable either", () => {
  const source = `import type { A } from "not-installed";\nimport { b } from "not-installed";\n`;
  assert.deepEqual(at(check(tiny("types-unseen", `{ ${LAYERS}, typeImports: "ignore" }`, source))), ["2"]);
});

test("a fixture named like a dependency stays a fixture", () => {
  const r = check(tiny("fixture-name", `{ layers: { domain: "src/domain/**", rest: "fixtures/**" } }`, `import "react";\n`, { "package.json": { workspaces: ["packages/*"], dependencies: { react: "18" } }, "fixtures/react/package.json": { name: "react" }, "fixtures/react/index.js": "" }));
  assert.deepEqual(r.found, []);
});

test("assets found through baseUrl", () => {
  for (const [name, options] of [["asset-base", { baseUrl: "src" }], ["asset-star", { paths: { "*": ["./src/*"] } }]]) {
    const r = check(tiny(name, `{ layers: { domain: "src/domain/**", infra: "src/infra/**", images: { files: "src/images/**", allowEmpty: true } }, rules: [{ from: "domain", allow: "images" }] }`, `import "images/logo.png";\nimport "images/beep.mp3";\nimport "infra/x.svg";\nimport "images/gone.png";\n`, { "tsconfig.json": { compilerOptions: options }, "src/images/logo.png": "", "src/images/beep.mp3": "", "src/infra/x.svg": "" }));
    assert.deepEqual(at(r), ["3", "4"], name);
  }
});

test("folders named like Node modules", () => {
  const r = check(tiny("builtin-names", `{ ${LAYERS} }`, `import "events/db";\nimport "util/db";\nimport "events";\nimport "util/types";\nimport "node:events";\n`));
  assert.deepEqual(untraced(r), ["events/db", "util/db"]);
});

test("paths from the app's own root, as Vite reads them", () => {
  const r = check(tiny("vite-root", `{ layers: { domain: "**/src/domain/**", infra: "**/src/infra/**" } }`, `import "/src/infra/db";\nimport "/vite.svg";\n`, { "apps/web/src/domain/b.ts": `import "/src/infra/only";\n`, "apps/web/src/infra/only.ts": "" }));
  assert.deepEqual(r.found.map((d) => `${d.file}:${d.line}`).sort(), ["apps/web/src/domain/b.ts:1", "src/domain/a.ts:1"]);
});

test("exports that point into a folder not built yet", () => {
  const r = check(tiny("unbuilt", `{ layers: { domain: "src/domain/**", internal: "packages/db/src/internal/**", db: "packages/db/**" }, rules: [{ from: "domain", allow: "db" }] }`, `import "@acme/db/admin";\nimport "@acme/db";\n`, { "package.json": { workspaces: ["packages/*"] }, "packages/db/package.json": { name: "@acme/db", exports: { ".": { types: "./dist/types/index.d.ts", default: "./dist/index.js" }, "./admin": "./dist/internal/admin.js" } }, "packages/db/src/index.ts": "", "packages/db/src/internal/admin.ts": "" }));
  assert.deepEqual(at(r), ["1"]);
});

test("a workspace package that no layer reaches into is no concern", () => {
  const r = check(tiny("no-layer-package", `{ ${LAYERS} }`, `import "tool";\n`, { "package.json": { workspaces: ["packages/*"] }, "packages/tool/package.json": { name: "tool", main: "dist/x.js" }, "packages/tool/odd/x.ts": "" }));
  assert.deepEqual(r.found, []);
});

test("aliases that start with a slash", () => {
  const source = `import "/@/infra/db";\n`;
  assert.deepEqual(at(check(tiny("slash-paths", `{ ${LAYERS} }`, source, { "tsconfig.json": { compilerOptions: { paths: { "/@/*": ["./src/*"] } } } }))), ["1"]);
  assert.deepEqual(at(check(tiny("slash-aliases", `{ ${LAYERS}, aliases: { "/@/*": "src/*" } }`, source))), ["1"]);
});

test("a fixture workspace that reuses a package name does not take it over", () => {
  const tree = { "package.json": { workspaces: ["packages/*"] }, "packages/db/package.json": { name: "@acme/db", main: "index.js" }, "packages/db/index.js": "", "tests/fixture/package.json": { workspaces: ["packages/*"] }, "tests/fixture/packages/db/package.json": { name: "@acme/db", main: "index.js" }, "tests/fixture/packages/db/index.js": "" };
  const r = check(tiny("fixture-workspace", `{ layers: { domain: "src/domain/**", db: "packages/db/**", tests: "tests/**" } }`, `import "@acme/db";\n`, tree));
  assert.deepEqual(r.found.map((d) => /layer "(\w+)"\. Import/.exec(d.message)?.[1]), ["db"]);
});
