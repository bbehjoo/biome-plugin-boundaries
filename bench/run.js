// Time `biome lint` and `biome check` on a generated project, with and without the plugin.
// node bench/run.js [files] [runs]
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { biome, NAME, repo, sync } from "../test/helpers.js";

const FILES = +(process.argv[2] ?? 2000);
const RUNS = +(process.argv[3] ?? 10);
const dir = path.join(repo, ".work", `bench-${FILES}`);
const layers = ["shared", "domain", "infra", "app", "features"];
const per = Math.ceil(FILES / layers.length);

rmSync(dir, { recursive: true, force: true });
const put = (f, text) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), text);
};
let seed = 1;
const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
let imports = 0;
for (const [li, layer] of layers.entries()) {
  for (let i = 0; i < per; i++) {
    const lines = [`import { readFileSync } from "node:fs";`, `import React from "react";`];
    const names = [];
    for (let k = 0; k < 8; k++) {
      // Mostly downwards, about 1 in 50 upwards, half through the alias.
      const to = rand(50) === 0 ? layers[rand(5)] : layers[rand(li + 1)];
      const n = rand(per);
      names.push(`f${k}`);
      lines.push(`import { f as f${k} } from "${k % 2 ? "@/" : "../../"}${to}/m${n % 20}/file${n}";`);
    }
    imports += 10;
    for (let k = 0; k < 12; k++) lines.push(`export function g${k}(a: number, b: string) {\n  const x = ${names[k % 8]}(a + ${k}, b.trim());\n  if (x > ${k}) {\n    return [a, x].map((v) => v * 2).filter((v) => v > 1).length;\n  }\n  return Math.max(x, b.length);\n}`);
    lines.push(`export const f = (a: number, b: string): number => g0(a, b) + g1(a, b) + (readFileSync ? 1 : 0) + (React ? 1 : 0);\n`);
    put(`src/${layer}/m${i % 20}/file${i}.ts`, lines.join("\n"));
  }
}
put("package.json", `{ "name": "bench", "private": true, "type": "module" }`);
put("tsconfig.json", `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`);
for (const f of ["package.json", "src"]) cpSync(path.join(repo, f), path.join(dir, "node_modules", NAME, f), { recursive: true });
const config = (extra) => `import { boundaries } from "${NAME}";
import project from "./boundaries.project.js";
export const boundary = boundaries({ project, ${extra}
  layers: { shared: "src/shared/**", domain: "src/domain/**", infra: "src/infra/**", app: "src/app/**", features: "src/features/**" },
  rules: [{ from: "domain", allow: "shared" }, { from: "infra", allow: ["shared", "domain"] }, { from: "app", allow: ["shared", "domain", "infra"] }, { from: "features", allow: "*" }],
});\n`;
put("boundaries.js", config(""));
put("boundaries.nocalls.js", config("callees: [],"));
put("empty.js", `import { ast, defineRule } from "@biomejs/runtime/plugin";\nexport const empty = defineRule({ query: ast("JS_DEBUGGER_STATEMENT"), run() {} });\n`);

const time = (args) => {
  const ms = [];
  let out;
  for (let i = 0; i <= RUNS; i++) {
    const t = performance.now();
    out = biome(dir, ...args).out;
    if (i) ms.push(performance.now() - t); // first run warms the disk cache
  }
  ms.sort((a, b) => a - b);
  return { median: ms[ms.length >> 1], min: ms[0], max: ms.at(-1), found: (out.match(/title=plugin/g) ?? []).length, errored: /errored|Error\(s\)/.test(out) };
};

console.log(`${per * layers.length} files, ${imports} imports, ${RUNS} runs each, ${process.env.BIOME_BIN ?? "Biome from node_modules"}`);
for (const preset of ["none", "recommended"]) {
  let base;
  for (const [label, plugin, flags] of [
    ["no plugin", undefined, []],
    ["empty plugin", "./empty.js", []],
    ["boundaries", "./boundaries.js", []],
    ["boundaries, callees: []", "./boundaries.nocalls.js", []],
    ["boundaries, file list", "./boundaries.js", ["--files"]],
  ]) {
    sync(dir, ...flags);
    put("biome.json", JSON.stringify({ plugins: plugin ? [plugin] : [], files: { includes: ["src/**"] }, linter: { rules: { preset } } }));
    const r = time(["lint", "--max-diagnostics=none", "--reporter=github"]);
    base ??= r.median;
    console.log(`rules ${preset.padEnd(11)} | ${label.padEnd(24)} | median ${r.median.toFixed(0).padStart(5)} ms (${r.min.toFixed(0)}-${r.max.toFixed(0)}) | +${(r.median - base).toFixed(0)} ms | ${r.found} reported${r.errored ? " | ERRORED" : ""}`);
  }
}
