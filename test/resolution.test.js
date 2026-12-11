// Where TypeScript's own resolver finds a project file, ours must name the same one.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { scan } from "../bin/sync.js";
import { candidates, compile, targets } from "../src/core.js";
import { files, setup } from "./helpers.js";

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
    const data = scan(dir, { files: true });
    const c = compile({ layers: { all: "**" }, project: data });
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
        const ours = targets(c, rel(dir, file), spec)?.flatMap(candidates).find((f) => c.files.has(f));
        assert.equal(ours, rel(dir, hit), `${rel(dir, file)} imports ${spec}`);
        compared++;
      }
    }
    assert.ok(compared >= least, `only ${compared} imports compared`);
  });
}
