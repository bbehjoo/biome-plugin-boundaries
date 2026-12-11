import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { candidates, cleanGlob, globToRegExp, join, relativeTo } from "../src/core.js";
import { findRoot } from "../src/root.js";
import { listFiles, parseJsonc, scan } from "../src/scan.js";
import { setup, sync } from "./helpers.js";

test("sync --check notices a stale or missing file and writes nothing", () => {
  const dir = setup("layered", "sync-check");
  const out = path.join(dir, "boundaries.generated.mjs");
  assert.match(sync(dir, "--check").stderr, /missing/);
  assert.ok(!existsSync(out));
  const first = sync(dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /shared: 2/);
  assert.equal(sync(dir, "--check").status, 0);
  writeFileSync(out, readFileSync(out, "utf8").replace(/\n/g, "\r\n"));
  assert.equal(sync(dir, "--check").status, 0, "Windows line ends are not a change");
  writeFileSync(path.join(dir, "src/domain/new.ts"), "");
  assert.match(sync(dir, "--check").stderr, /out of date/);
});

test("arguments", () => {
  const dir = setup("layered", "sync-args");
  for (const args of [["--nope"], ["nope"], ["--config"]]) {
    const r = sync(dir, ...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Unknown argument[\s\S]*Usage/);
  }
  assert.match(sync(dir, "--config", "gone.mjs").stderr, /There is no/);
});

test("a file it did not write is left alone", () => {
  const dir = setup("layered", "sync-mine");
  writeFileSync(path.join(dir, "boundaries.generated.mjs"), "export const mine = 1;\n");
  const r = sync(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /was not written by this command/);
  assert.equal(readFileSync(path.join(dir, "boundaries.generated.mjs"), "utf8"), "export const mine = 1;\n");
});

test("scan reads paths through extends, package imports and workspace packages", () => {
  const mono = scan(setup("monorepo", "scan-mono"));
  const web = mono.scopes.find((s) => s.dir === "apps/web");
  assert.deepEqual(web.paths, { "~/*": ["apps/web/src/*"] });
  assert.deepEqual(mono.scopes.find((s) => s.dir === "packages/ui").paths, { "@lib/data": ["packages/data/src/index.ts"] });
  assert.deepEqual(mono.packages["@acme/ui"], { dir: "packages/ui", exports: { ".": "packages/ui/src/index.ts", "./button": "packages/ui/src/button.ts" } });
  assert.deepEqual(mono.packages["@acme/data"].exports, { ".": "packages/data/src/index.ts" });
  const one = scan(setup("layered", "scan-layered"));
  assert.deepEqual(one.scopes[0].paths, { "@/*": ["src/*"], "~infra": ["src/infra/index.ts"] });
  assert.deepEqual(one.imports, [{ dir: "", imports: { "#infra/*": ["src/infra/*.ts"] } }]);
});

test("workspace folders from pnpm-workspace.yaml", () => {
  for (const [i, yaml] of ["packages:\n  # ours\n  - 'libs/*'\n\n  - \"tools/**\" # more\n  - '!libs/old'\ncatalog:\n  - no/*\n", "packages: ['libs/*', tools/**, \"!libs/old\"]\n", "packages:\r\n- libs/*\r\n- tools/**\r\n- '!libs/old'\r\n", '"packages":\n  - libs/{build,old}\n  - tools/**\n  - "!libs/old"\n', "packages:\n  - libs/+(build|new)\n  - tools/**\n"].entries()) {
    const dir = setup("tiny", `pnpm-${i}`);
    writeFileSync(path.join(dir, "pnpm-workspace.yaml"), yaml);
    for (const p of ["libs/build", "libs/old", "tools/a/b", "fixtures/react", "no/x"]) {
      mkdirSync(path.join(dir, p), { recursive: true });
      writeFileSync(path.join(dir, p, "package.json"), JSON.stringify({ name: path.basename(p) }));
    }
    assert.deepEqual(Object.keys(scan(dir).packages).sort(), ["b", "build"]);
  }
});

test("git decides which files count", (t) => {
  const dir = path.join(os.tmpdir(), `boundaries-git-${process.pid}`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of ["src/é.ts", "src/gone.ts", "copy/src/a.ts", "node_modules/x/a.ts"]) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), "");
  }
  writeFileSync(path.join(dir, ".gitignore"), "copy/\n");
  const git = (...a) => execFileSync("git", a, { cwd: dir });
  git("init", "-q");
  git("add", "-A");
  rmSync(path.join(dir, "src/gone.ts"));
  writeFileSync(path.join(dir, "src/new.ts"), "");
  assert.deepEqual(listFiles(dir), [".gitignore", "src/new.ts", "src/é.ts"]);
  assert.deepEqual(listFiles(path.join(dir, "src")), ["new.ts", "é.ts"]);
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
  const m = (g, p) => globToRegExp(cleanGlob(g, "t")).test(p);
  assert.ok(m("src/a/**", "src/a/b/c.ts") && m("src/a", "src/a/b/c.ts") && m("./src/a/", "src/a/c.ts"));
  assert.ok(!m("src/a/**", "src/ab/c.ts"));
  assert.ok(m("src/*/index.ts", "src/x/index.ts") && !m("src/*/index.ts", "src/x/y/index.ts"));
  assert.ok(m("**/*.repo.ts", "a.repo.ts") && m("**/*.repo.ts", "x/y/a.repo.ts"));
  assert.ok(m("src/{a,b}/**", "src/b/c.ts") && !m("src/{a,b}/**", "src/c/c.ts"));
  assert.ok(m("src/(group)/[id]/[...all]/**", "src/(group)/[id]/[...all]/x.ts") && !m("src/[id]/**", "src/i/x.ts"));
  assert.ok(m("src/a.config.ts", "src/a.config.ts"));
});

test("paths on Windows and elsewhere", () => {
  assert.equal(join("src/a", "../b/./c"), "src/b/c");
  assert.equal(join("src", "../../x"), undefined);
  assert.equal(candidates("src/a.js")[0], "src/a.ts");
  assert.equal(findRoot("/home/me/app/config", ".."), "/home/me/app");
  assert.equal(findRoot("/home/me/app"), "/home/me/app");
  assert.equal(findRoot("C:/me/app/config", ".."), "C:/me/app");
  assert.throws(() => findRoot(undefined), /does not reveal/);
  assert.equal(relativeTo("C:/Me/App", "c:\\me\\app\\src\\A.ts"), "src/A.ts");
  assert.equal(relativeTo("/me/app", "/ME/app/src/a.ts"), undefined);
});
