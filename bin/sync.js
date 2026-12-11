#!/usr/bin/env node
// Writes boundaries.project.js: the parts of the project a Biome plugin cannot read for itself.
// tsconfig "paths", package.json "imports", workspace package names and, with --files, the list of source files.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const OUT = "boundaries.project.js";
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".nuxt", ".turbo", ".nx", ".cache"]);
const SOURCE = /\.(?:[cm]?[jt]sx?|json|vue|svelte|astro)$/;
const CONDITIONS = ["source", "development", "types", "import", "module", "default", "node", "browser", "require"];

/** JSON with comments and trailing commas. String aware, because "@/*" looks like a comment. */
export function parseJsonc(text) {
  const out = text.replace(/^\uFEFF/, "").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : " "));
  return JSON.parse(out.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m === "," ? "" : m)));
}

function walk(root) {
  const files = [];
  const visit = (dir) => {
    for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) visit(rel);
      } else if (e.isFile()) files.push(rel);
    }
  };
  visit("");
  return files.sort();
}

const rel = (root, abs) => path.relative(root, abs).replace(/\\/g, "/");

/** paths and baseUrl after following "extends". Targets come back relative to the root. */
function readTsconfig(root, file, warn, seen = new Set()) {
  if (seen.has(file)) return {};
  seen.add(file);
  let json;
  try {
    json = parseJsonc(readFileSync(file, "utf8"));
  } catch (e) {
    warn(`skipped ${rel(root, file)}: ${e.message}`);
    return {};
  }
  const dir = path.dirname(file);
  let result = {};
  for (const ext of [json?.extends ?? []].flat()) {
    const found = findExtended(dir, ext);
    if (found) result = { ...result, ...readTsconfig(root, found, warn, seen) };
    else warn(`could not find "${ext}", extended by ${rel(root, file)}`);
  }
  const o = json?.compilerOptions ?? {};
  if (o.baseUrl !== undefined) result.baseUrl = path.resolve(dir, o.baseUrl);
  if (o.paths) {
    const base = result.baseUrl ?? dir;
    result.paths = Object.fromEntries(Object.entries(o.paths).map(([k, v]) => [k, v.map((t) => rel(root, path.resolve(base, t)))]));
  }
  return result;
}

function findExtended(dir, ext) {
  if (/^\.{0,2}[\\/]|^\.{1,2}$/.test(ext) || path.isAbsolute(ext)) {
    const p = path.resolve(dir, ext);
    return [p, `${p}.json`].find((f) => existsSync(f) && statSync(f).isFile());
  }
  const req = createRequire(path.join(dir, "x.js"));
  for (const t of [ext, `${ext}.json`, `${ext}/tsconfig.json`]) {
    try {
      return req.resolve(t);
    } catch {}
  }
}

/** First target in an exports/imports value that is a source file we can see. */
function pick(value, exists) {
  if (typeof value === "string") return exists(value) ? value : undefined;
  if (Array.isArray(value)) return value.map((v) => pick(v, exists)).find(Boolean);
  if (value && typeof value === "object") {
    const order = [...CONDITIONS.filter((c) => c in value), ...Object.keys(value).filter((c) => !CONDITIONS.includes(c))];
    return order.map((c) => pick(value[c], exists)).find(Boolean);
  }
}

export function scan(root, { files: withFiles = false, warn = () => {} } = {}) {
  const files = walk(root);
  const has = new Set(files);
  const scopes = new Map();
  const scope = (dir) => scopes.get(dir) ?? scopes.set(dir, { dir, paths: {} }).get(dir);
  // tsconfig.json first so it wins over tsconfig.app.json and friends in the same folder.
  const configs = files.filter((f) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(f)).sort((a, b) => a.length - b.length);
  for (const f of configs) {
    const { paths, baseUrl } = readTsconfig(root, path.join(root, f), warn);
    const s = scope(f.includes("/") ? path.posix.dirname(f) : "");
    s.paths = { ...paths, ...s.paths };
    if (baseUrl !== undefined) s.baseUrl ??= rel(root, baseUrl);
  }
  const packages = {};
  for (const f of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(path.join(root, f), "utf8"));
    } catch (e) {
      warn(`skipped ${f}: ${e.message}`);
      continue;
    }
    const dir = f.includes("/") ? path.posix.dirname(f) : "";
    const at = (p) => path.posix.join(dir, p);
    const exists = (p) => has.has(at(p));
    for (const [key, value] of Object.entries(pkg.imports ?? {})) {
      const target = pick(value, (p) => p.startsWith("./") && (p.includes("*") || exists(p)));
      if (target) {
        // "imports" apply to every file of the package, also those under a nested tsconfig.
        const ds = [...scopes.keys()].filter((d) => dir === "" || d === dir || d.startsWith(`${dir}/`));
        for (const d of new Set([dir, ...ds])) scope(d).paths[key] ??= [at(target)];
      }
    }
    if (!pkg.name || dir === "") continue;
    const entry = { dir };
    const table = pkg.exports && typeof pkg.exports === "object" && Object.keys(pkg.exports).some((k) => k[0] === ".") ? pkg.exports : { ".": pkg.exports };
    for (const [key, value] of Object.entries(table)) {
      const target = key.includes("*") ? undefined : (pick(value, exists) ?? (key === "." ? ["source", "types", "module", "main"].map((k) => pkg[k]).find((p) => typeof p === "string" && exists(p)) : undefined));
      if (target) (entry.exports ??= {})[key] = at(target);
    }
    packages[pkg.name] = entry;
  }
  // A nested scope with no paths of its own still blocks the parent's, as in TypeScript, so keep it.
  const out = { scopes: [...scopes.values()].filter((s) => s.dir !== "" || Object.keys(s.paths).length || s.baseUrl !== undefined), packages };
  if (withFiles) out.files = files.filter((f) => SOURCE.test(f));
  return out;
}

export const render = (data) =>
  `// Generated by "biome-boundaries sync". Do not edit. Run it again after changing tsconfig paths, workspace packages${data.files ? ", or source files" : ""}.\nexport default ${JSON.stringify(data, null, 1)};\n`;

function main(argv) {
  const [cmd, ...rest] = argv;
  const flags = rest.filter((a) => a.startsWith("--"));
  const bad = flags.filter((f) => !["--files", "--check"].includes(f));
  if (cmd !== "sync" || bad.length) {
    console.error("Usage: biome-boundaries sync [folder] [--files] [--check]\n  --files  also record every source file, for exact resolution\n  --check  write nothing, exit 1 when the file is out of date");
    return 2;
  }
  const root = path.resolve(rest.find((a) => !a.startsWith("--")) ?? ".");
  const text = render(scan(root, { files: flags.includes("--files"), warn: (m) => console.error(`warning: ${m}`) }));
  const out = path.join(root, OUT);
  const old = existsSync(out) ? readFileSync(out, "utf8").replace(/\r\n/g, "\n") : undefined;
  if (flags.includes("--check")) {
    if (old === text) return 0;
    console.error(`${OUT} is out of date. Run: npx biome-boundaries sync${flags.includes("--files") ? " --files" : ""}`);
    return 1;
  }
  if (old !== text) writeFileSync(out, text);
  console.log(`${OUT} ${old === text ? "already up to date" : "written"}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
