import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NAME, biome, check, expected, setup, short, sync } from "./helpers.js";

for (const flags of [[], ["--files"]]) {
  const mode = flags.length ? "with file list" : "without file list";
  for (const fixture of ["layered", "monorepo"]) {
    test(`${fixture}, ${mode}: exactly the marked imports are reported`, () => {
      const dir = setup(fixture, `${fixture}${flags.join("")}`);
      assert.equal(sync(dir, ...flags).status, 0);
      const r = check(dir);
      const want = expected(dir);
      assert.ok(want.length > 5);
      assert.deepEqual(short(r.found), want);
      assert.equal(r.status, 1);
      assert.ok(r.found.every((d) => d.level === "error"));
    });
  }
}

/** A throwaway project: domain/a.ts with the given source, infra/db.ts, and a config without the generated file. */
function tiny(name, config, source) {
  const dir = setup("tiny", name);
  writeFileSync(path.join(dir, "boundaries.js"), `import { boundaries } from "biome-plugin-boundaries-placeholder";\nexport const boundary = boundaries(${config});\n`);
  if (source) writeFileSync(path.join(dir, "src/domain/a.ts"), source);
  return dir;
}
const LAYERS = `layers: { domain: "src/domain/**", infra: "src/infra/**" }`;
const at = (r) => r.found.map((d) => `${d.line}`);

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

test("severity warn does not fail the run", () => {
  const r = check(tiny("warn", `{ ${LAYERS}, severity: "warning" }`));
  assert.deepEqual(r.found.map((d) => d.level), ["warning"]);
  assert.equal(r.status, 0);
});

test("aliases can be written by hand, without the generated file", () => {
  const dir = tiny("alias", `{ ${LAYERS}, aliases: { "@/*": "src/*" } }`, `import { db } from "@/infra/db";\nexport default db;\n`);
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("an alias that is not configured gives a warning", () => {
  const dir = tiny("alias-missing", `{ ${LAYERS} }`, `import { db } from "@/infra/db";\nexport default db;\n`);
  const r = check(dir);
  assert.deepEqual(r.found.map((d) => [d.level, d.message]), [["warning", 'Boundaries cannot tell where "@/infra/db" points. Add it to "aliases" or run "npx biome-boundaries sync".']]);
  assert.equal(r.status, 0);
});

test("config mistakes fail the run and say why", () => {
  for (const [name, config, reason] of [
    ["bad-layer", `{ ${LAYERS}, rules: [{ from: "domian", allow: "infra" }] }`, /unknown layer "domian"/],
    ["bad-key", `{ ${LAYERS}, rulez: [] }`, /unknown option "rulez"/],
    ["no-layers", `{}`, /define at least one layer/],
  ]) {
    const r = check(tiny(name, config));
    assert.match(r.out, reason);
    assert.equal(r.status, 1);
  }
});

test("config in a subfolder with a relative root", () => {
  const dir = tiny("subfolder", `{ ${LAYERS} }`);
  mkdirSync(path.join(dir, "config"));
  writeFileSync(path.join(dir, "config/boundaries.js"), `import { boundaries } from "biome-plugin-boundaries-placeholder";\nexport const boundary = boundaries({ root: "..", ${LAYERS} });\n`);
  writeFileSync(path.join(dir, "biome.json"), readFileSync(path.join(dir, "biome.json"), "utf8").replace("./boundaries.js", "./config/boundaries.js"));
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("biome run from a subfolder", () => {
  const dir = tiny("cwd", `{ ${LAYERS} }`);
  assert.deepEqual(at(check(path.join(dir, "src"))), ["1"]);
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

test("two possible files: the first layer wins without a file list, exact with one", () => {
  const source = `import { x } from "../thing";\nexport default x;\n`;
  const cfg = (p) => `{ ${p} layers: { domain: "src/domain/**", open: "src/thing.ts", closed: "src/thing/**" }, rules: [{ from: "domain", allow: "open" }] }`;
  const dir = tiny("ambiguous", cfg(""), source);
  mkdirSync(path.join(dir, "src/thing"));
  writeFileSync(path.join(dir, "src/thing/index.ts"), "export const x = 1;\n");
  assert.deepEqual(check(dir).found, []);
  sync(dir, "--files");
  writeFileSync(path.join(dir, "boundaries.js"), `import { boundaries } from "biome-plugin-boundaries-placeholder";\nimport project from "./boundaries.project.js";\nexport const boundary = boundaries(${cfg("project,")});\n`);
  assert.deepEqual(at(check(dir)), ["1"]);
});

test("biome lint --suppress writes a comment that works", () => {
  const dir = tiny("suppress", `{ ${LAYERS} }`);
  biome(dir, "lint", "--suppress", "--reason=known");
  const text = readFileSync(path.join(dir, "src/domain/a.ts"), "utf8");
  assert.match(text, /biome-ignore lint\/plugin.*: known/);
  assert.deepEqual(check(dir).found, []);
});
