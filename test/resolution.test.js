// Where TypeScript's own resolver finds a project file, ours must name the same one.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { scan } from "../src/scan.js";
import { candidates, compile, targets } from "../src/core.js";
import { files, setup, work } from "./helpers.js";

const rel = (dir, f) => path.relative(dir, f).replace(/\\/g, "/");

function tsconfigFor(dir, file) {
  for (let d = path.dirname(file); d.startsWith(dir); d = path.dirname(d)) {
    const f = path.join(d, "tsconfig.json");
    if (existsSync(f)) return ts.parseJsonConfigFileContent(ts.readConfigFile(f, ts.sys.readFile).config, ts.sys, d).options;
  }
  return {};
}

for (const [fixture, least] of [["layered", 30], ["monorepo", 9]]) {
  test(`${fixture}: same file as TypeScript`, () => {
    const dir = setup(fixture, `resolve-${fixture}`);
    const data = scan(dir);
    const c = compile({ layers: { all: "**" } }, data);
    for (const [name, { dir: at }] of Object.entries(data.packages)) {
      const link = path.join(dir, "node_modules", name);
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(path.join(dir, at), link, "junction");
    }
    let compared = 0;
    for (const file of files(dir).filter((f) => /\.(ts|tsx|cjs)$/.test(f))) {
      const options = { ...tsconfigFor(dir, file), module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true };
      for (const { fileName: spec } of ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles) {
        const hit = ts.resolveModuleName(spec, file, options, ts.sys).resolvedModule?.resolvedFileName;
        if (!hit || hit.includes("node_modules")) continue;
        const ours = targets(c, rel(dir, file), spec).flatMap((t) => t.paths).flatMap(candidates).find((f) => c.files.has(f));
        assert.equal(ours, rel(dir, hit), `${rel(dir, file)} imports ${spec}`);
        compared++;
      }
    }
    assert.ok(compared >= least, `only ${compared} imports compared`);
  });
}

/** Both resolvers on one small project. `null` means outside the project or not found. */
function both(name, tree, from, spec) {
  const dir = path.join(work, `tsc-${name}`);
  rmSync(dir, { recursive: true, force: true });
  for (const [f, text] of Object.entries(tree)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), typeof text === "string" ? text : JSON.stringify(text));
  }
  const data = scan(dir);
  const c = compile({ layers: { all: "**" } }, data);
  const ours = targets(c, from, spec).flatMap((t) => t.paths).flatMap(candidates).find((f) => c.files.has(f)) ?? null;
  const options = { ...tsconfigFor(dir, path.join(dir, from)), module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const hit = ts.resolveModuleName(spec, path.join(dir, from), options, ts.sys).resolvedModule?.resolvedFileName;
  return [ours, hit && !hit.includes("node_modules") ? rel(dir, hit) : null];
}

const X = "export const x = 1;";
for (const [name, tree, from, spec, want, oursOnly] of [
  ["configDir", { "base/tsconfig.json": { compilerOptions: { paths: { "@/*": ["${configDir}/src/*"] } } }, "app/tsconfig.json": { extends: "../base/tsconfig.json" }, "app/src/a.ts": X, "app/src/b.ts": X }, "app/src/a.ts", "@/b", "app/src/b.ts"],
  ["inherited paths, own baseUrl", { "tsconfig.base.json": { compilerOptions: { paths: { "@/*": ["lib/*"] } } }, "app/tsconfig.json": { extends: "../tsconfig.base.json", compilerOptions: { baseUrl: "." } }, "app/a.ts": X, "app/lib/b.ts": X, "lib/b.ts": X }, "app/a.ts", "@/b", "app/lib/b.ts"],
  ["inherited paths, no baseUrl", { "tsconfig.base.json": { compilerOptions: { paths: { "@/*": ["./lib/*"] } } }, "app/tsconfig.json": { extends: "../tsconfig.base.json" }, "app/a.ts": X, "app/lib/b.ts": X, "lib/b.ts": X }, "app/a.ts", "@/b", "lib/b.ts"],
  ["baseUrl null", { "tsconfig.base.json": { compilerOptions: { baseUrl: "lib" } }, "tsconfig.json": { extends: "./tsconfig.base.json", compilerOptions: { baseUrl: null } }, "a.ts": X, "lib/b.ts": X }, "a.ts", "b", null],
  ["baseUrl", { "tsconfig.json": { compilerOptions: { baseUrl: "src" } }, "src/a.ts": X, "src/lib/b.ts": X }, "src/a.ts", "lib/b", "src/lib/b.ts"],
  ["references", { "tsconfig.json": { files: [], references: [{ path: "./tsconfig.app.json" }] }, "tsconfig.app.json": { compilerOptions: { paths: { "@/*": ["./src/*"] } } }, "src/a.ts": X, "src/b.ts": X }, "src/a.ts", "@/b", "src/b.ts", true],
  ["extends list", { "one.json": { compilerOptions: { paths: { "@/*": ["./one/*"] } } }, "two.json": { compilerOptions: { paths: { "@/*": ["./two/*"] } } }, "tsconfig.json": { extends: ["./one.json", "./two.json"] }, "a.ts": X, "one/b.ts": X, "two/b.ts": X }, "a.ts", "@/b", "two/b.ts"],
]) {
  test(`tsconfig ${name}: same file as TypeScript`, () => {
    const [ours, theirs] = both(name.replace(/\W+/g, "-"), tree, from, spec);
    assert.equal(ours, want);
    // This test asks TypeScript about one tsconfig.json at a time, so it does not follow references.
    if (!oursOnly) assert.equal(theirs, want);
  });
}
