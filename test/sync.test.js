import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseJsonc, scan } from "../bin/sync.js";
import { candidates, globToRegExp, join } from "../src/core.js";
import { setup, sync } from "./helpers.js";

test("sync --check notices a stale file", () => {
  const dir = setup("layered", "sync-check");
  assert.equal(sync(dir, "--check").status, 1);
  assert.equal(sync(dir).status, 0);
  assert.equal(sync(dir, "--check").status, 0);
  writeFileSync(path.join(dir, "tsconfig.json"), `{ "compilerOptions": { "paths": { "$/*": ["./src/*"] } } }`);
  assert.equal(sync(dir, "--check").status, 1);
  assert.match(sync(dir, "--nope").stderr, /Usage/);
});

test("scan reads paths through extends, package imports and workspace packages", () => {
  const mono = scan(setup("monorepo", "scan-mono"));
  const web = mono.scopes.find((s) => s.dir === "apps/web");
  assert.deepEqual(web.paths, { "~/*": ["apps/web/src/*"] });
  assert.deepEqual(mono.scopes.find((s) => s.dir === "packages/ui").paths, { "@lib/data": ["packages/data/src/index.ts"] });
  assert.deepEqual(mono.packages["@acme/ui"], { dir: "packages/ui", exports: { "./button": "packages/ui/src/button.ts" } });
  assert.deepEqual(mono.packages["@acme/data"].exports, { ".": "packages/data/src/index.ts" });
  const one = scan(setup("layered", "scan-layered"));
  assert.deepEqual(one.scopes[0].paths, { "@/*": ["src/*"], "~infra": ["src/infra/index.ts"], "#infra/*": ["src/infra/*.ts"] });
});

test("a broken tsconfig is a warning, not a crash", () => {
  const dir = setup("layered", "scan-broken");
  appendFileSync(path.join(dir, "tsconfig.json"), "{{{");
  const seen = [];
  scan(dir, { warn: (m) => seen.push(m) });
  assert.match(seen.join(), /skipped tsconfig\.json/);
});

test("jsonc keeps globs inside strings", () => {
  assert.deepEqual(parseJsonc(`{ /* c */ "@/*": ["./*", "a,]",], // x\n }`), { "@/*": ["./*", "a,]"] });
});

test("globs", () => {
  const m = (g, p) => globToRegExp(g).test(p);
  assert.ok(m("src/a/**", "src/a/b/c.ts"));
  assert.ok(!m("src/a/**", "src/ab/c.ts"));
  assert.ok(m("src/*/index.ts", "src/x/index.ts"));
  assert.ok(!m("src/*/index.ts", "src/x/y/index.ts"));
  assert.ok(m("**/*.repo.ts", "a.repo.ts") && m("**/*.repo.ts", "x/y/a.repo.ts"));
  assert.ok(m("src/{a,b}/**", "src/b/c.ts") && !m("src/{a,b}/**", "src/c/c.ts"));
  assert.ok(m("src/[(]group[)]/**", "src/(group)/x.ts") && m("src/(group)/**", "src/(group)/x.ts"));
  assert.ok(m("src/[!a]/**", "src/b/x.ts") && !m("src/[!a]/**", "src/a/x.ts"));
});

test("paths", () => {
  assert.equal(join("src/a", "../b/./c"), "src/b/c");
  assert.equal(join("src", "../../x"), undefined);
  assert.equal(candidates("src/a.js")[0], "src/a.ts");
});
