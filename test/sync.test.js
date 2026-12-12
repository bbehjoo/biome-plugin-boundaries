import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { candidates, cleanGlob, globToRegExp, join, relativeTo } from "../src/core.js";
import { findRoot } from "../src/root.js";
import { listFiles, parseJsonc, scan } from "../src/scan.js";
import { cli, repo, setup, sync } from "./helpers.js";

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

test("an older Biome is named, with the way to update it", () => {
  const dir = setup("layered", "sync-old-biome");
  mkdirSync(path.join(dir, "node_modules/@biomejs/biome"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules/@biomejs/biome/package.json"), JSON.stringify({ name: "@biomejs/biome", version: "2.4.8" }));
  const r = sync(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Biome 2\.4\.8 is installed, and JavaScript plugins need 2\.6\.5 or later[\s\S]*@biomejs\/biome@latest[\s\S]*biome migrate --write/);
});

test("help and version", () => {
  const dir = setup("tiny", "sync-help");
  const help = cli(dir, "--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: biome-boundaries sync/);
  assert.equal(cli(dir, "--version").stdout.trim(), JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")).version);
  assert.equal(cli(dir).status, 1);
});

test("a biome.json that does not load the generated file gets a note", () => {
  const dir = setup("layered", "sync-unlisted");
  assert.doesNotMatch(sync(dir).stderr, /note:/);
  writeFileSync(path.join(dir, "biome.json"), "{}");
  for (const args of [[], ["--check"]]) {
    const r = sync(dir, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /note: no biome\.json here or above lists boundaries\.generated\.mjs/);
  }
  // Biome reads this name too.
  rmSync(path.join(dir, "biome.json"));
  writeFileSync(path.join(dir, ".biome.json"), '{ "plugins": ["./boundaries.generated.mjs"] }');
  assert.doesNotMatch(sync(dir).stderr, /note:/);
});

test("without git, every file outside node_modules counts", () => {
  const dir = setup("tiny", "sync-no-git", false);
  assert.deepEqual(listFiles(dir), ["biome.json", "package.json", "src/domain/a.ts", "src/infra/db.ts"]);
  writeFileSync(path.join(dir, "boundaries.config.mjs"), 'export default { layers: { domain: "src/domain", infra: "src/infra" } };\n');
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /domain: 1, infra: 1/);
});

test("a machine without git is told that its file list differs", () => {
  const dir = setup("layered", "sync-git-gone");
  const env = { ...process.env, PATH: "", Path: "" };
  const r = spawnSync(process.execPath, [path.join(repo, "bin/biome-boundaries.js"), "sync"], { cwd: dir, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /warning: git could not list the files/);
});

test("a config that needs Node is refused, because Biome could not load it", () => {
  const dir = setup("layered", "sync-node-import");
  const config = path.join(dir, "boundaries.config.mjs");
  writeFileSync(config, `import path from "node:path";\n${readFileSync(config, "utf8")}`);
  const r = sync(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /imports "node:path"\. Biome loads this file as well/);
  // The same words in a comment or in a message are not an import.
  const text = readFileSync(config, "utf8").replace('import path from "node:path";', '// Biome cannot import "node:fs"').replace("export default {", "export default {\n  message: 'never import \"node:fs\" in domain code',");
  writeFileSync(config, text);
  const ok = sync(dir);
  assert.equal(ok.status, 0, ok.stderr);
});

test("a personal global ignore file does not change what sync writes", () => {
  const dir = setup("layered", "sync-global-ignore");
  const first = sync(dir);
  assert.equal(first.status, 0, first.stderr);
  const excludes = path.join(dir, "..", "global-excludes");
  writeFileSync(excludes, "src/domain/\n");
  const r = spawnSync(process.execPath, [path.join(repo, "bin/biome-boundaries.js"), "sync", "--check"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.excludesFile", GIT_CONFIG_VALUE_0: excludes } });
  assert.equal(r.status, 0, r.stderr);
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
