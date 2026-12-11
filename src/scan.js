// Reads what a Biome plugin cannot: which files exist, tsconfig "paths", package.json "imports" and workspace packages.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { globToRegExp } from "./core.js";

const SOURCE = /\.(?:[cm]?[jt]sx?|json|vue|svelte|astro)$/;
const CONDITIONS = ["source", "development", "types", "import", "module", "default", "node", "browser", "require"];

/** JSON with comments and trailing commas. String aware, because "@/*" looks like a comment. */
export function parseJsonc(text) {
  const out = text.replace(/^\uFEFF/, "").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : " "));
  return JSON.parse(out.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m === "," ? "" : m)));
}

const rel = (root, abs) => path.relative(root, abs).replace(/\\/g, "/");
const dirOf = (file) => (file.includes("/") ? path.posix.dirname(file) : "");

/** Every file of the project that git does not ignore, or every file outside node_modules when there is no git. */
export function listFiles(root) {
  const git = (...args) => execFileSync("git", ["ls-files", "-z", ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
  let files;
  try {
    const deleted = new Set(git("--deleted"));
    files = git("--cached", "--others", "--exclude-standard").filter((f) => !deleted.has(f));
  } catch {}
  // No files at all means the folder itself is ignored by a repository around it.
  if (!files?.length) {
    files = [];
    const visit = (dir) => {
      for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const name = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (e.name !== ".git" && e.name !== "node_modules") visit(name);
        } else if (e.isFile()) files.push(name);
      }
    };
    visit("");
  }
  return [...new Set(files)].filter((f) => !/(^|\/)node_modules\//.test(f)).sort();
}

/** compilerOptions after following "extends": baseUrl, paths, and the folder the paths were written in. */
function readTsconfig(root, file, warn, leaf = path.dirname(file), seen = new Set()) {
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
  const resolve = (p) => path.resolve(dir, p.replace(/^\$\{configDir\}/, () => leaf));
  let result = {};
  for (const ext of [json?.extends ?? []].flat()) {
    const found = findExtended(dir, ext);
    if (found) result = { ...result, ...readTsconfig(root, found, warn, leaf, new Set(seen)) };
    else warn(`could not find "${ext}", extended by ${rel(root, file)}`);
  }
  const o = json?.compilerOptions ?? {};
  // null switches an inherited setting off.
  if (o.baseUrl === null) delete result.baseUrl;
  else if (typeof o.baseUrl === "string") result.baseUrl = resolve(o.baseUrl);
  if (o.paths === null) delete result.paths;
  else if (o.paths && typeof o.paths === "object") Object.assign(result, { paths: o.paths, pathsDir: dir });
  return result;
}

/** Targets relative to the root. They count from baseUrl if there is one, wherever the paths were written. */
function aliasesOf(root, file, warn) {
  const leaf = path.dirname(file);
  const { baseUrl, paths, pathsDir } = readTsconfig(root, file, warn);
  const at = (t) => rel(root, path.resolve(baseUrl ?? pathsDir, t.replace(/^\$\{configDir\}/, () => leaf)));
  return {
    baseUrl: baseUrl === undefined ? undefined : rel(root, baseUrl),
    paths: Object.fromEntries(Object.entries(paths ?? {}).map(([k, v]) => [k, [v].flat().filter((t) => typeof t === "string").map(at)])),
  };
}

function findExtended(dir, ext) {
  if (typeof ext !== "string") return undefined;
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

/**
 * The config of each folder: tsconfig.json and the ones beside it that it references, as Vite sets up. Failing that,
 * jsconfig.json, and failing that any other, such as the tsconfig.base.json at the top of an Nx workspace.
 */
function tsconfigs(files, read) {
  const byDir = new Map();
  for (const f of files.filter((f) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(f))) byDir.set(dirOf(f), [...(byDir.get(dirOf(f)) ?? []), f]);
  return [...byDir].flatMap(([dir, all]) => {
    const at = (name) => path.posix.join(dir, name);
    const main = [at("tsconfig.json"), at("jsconfig.json")].find((f) => all.includes(f));
    if (!main) return all;
    const refs = [read(main)?.references ?? []].flat().map((r) => (typeof r?.path === "string" ? at(r.path) : ""));
    return [main, ...all.filter((f) => f !== main && refs.includes(f))];
  });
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

/** Globs of the workspace's package folders, from package.json or pnpm-workspace.yaml. */
function workspaceGlobs(root, read) {
  const own = read("package.json")?.workspaces;
  const globs = Array.isArray(own) ? [...own] : [...(own?.packages ?? [])];
  const pnpm = path.join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpm)) {
    const block = /^packages:[ \t]*(\[[^\]]*\]|(?:(?:#.*)?\r?\n(?:[ \t]*(?:-.*|#.*)?(?=\r?\n|$)))+)/m.exec(readFileSync(pnpm, "utf8").replace(/^\uFEFF/, ""))?.[1] ?? "";
    for (const m of block.matchAll(/(?:^[ \t]*-[ \t]*|[[,]\s*)(?:"([^"]*)"|'([^']*)'|([^\s#,\]'"][^\s#,\]]*))/gm)) globs.push(m[1] ?? m[2] ?? m[3]);
  }
  return globs.filter((g) => typeof g === "string");
}

export const GENERATED = "boundaries.generated.mjs";

/** @returns {{ scopes: object[], packages: object, files: string[] }} paths relative to `root`, with "/" */
export function scan(root, { warn = () => {} } = {}) {
  const files = listFiles(root);
  const has = new Set(files);
  const read = (f) => {
    if (!has.has(f)) return undefined;
    try {
      return parseJsonc(readFileSync(path.join(root, f), "utf8"));
    } catch (e) {
      warn(`skipped ${f}: ${e.message}`);
    }
  };
  const scopes = new Map();
  const scope = (dir) => scopes.get(dir) ?? scopes.set(dir, { dir, paths: {} }).get(dir);
  for (const f of tsconfigs(files, read)) {
    const { paths, baseUrl } = aliasesOf(root, path.join(root, f), warn);
    const s = scope(dirOf(f));
    s.paths = { ...paths, ...s.paths };
    if (baseUrl !== undefined) s.baseUrl ??= baseUrl;
  }

  const globs = workspaceGlobs(root, read);
  const clean = (g) => globToRegExp(g.replace(/^!/, "").replace(/^\.\//, "").replace(/\/$/, ""));
  const inside = globs.filter((g) => g[0] !== "!").map(clean);
  const outside = globs.filter((g) => g[0] === "!").map(clean);
  const packages = {};
  for (const f of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    const dir = dirOf(f);
    const member = inside.some((re) => re.test(dir)) && !outside.some((re) => re.test(dir));
    const pkg = read(f);
    if (!pkg || typeof pkg !== "object") continue;
    const at = (p) => path.posix.join(dir, p);
    // A pattern counts when some file fits it.
    const exists = (p) => p.startsWith("./") && (p.includes("*") ? files.some((file) => fits(at(p), file)) : has.has(at(p)));
    for (const [key, value] of Object.entries(pkg.imports ?? {})) {
      const target = pick(value, exists);
      if (!target) continue;
      // "imports" apply to every file of the package, also those under a nested tsconfig.
      const ds = [...scopes.keys()].filter((d) => dir === "" || d === dir || d.startsWith(`${dir}/`));
      for (const d of new Set([dir, ...ds])) scope(d).paths[key] ??= [at(target)];
    }
    if (!pkg.name || dir === "" || !member) continue;
    const entry = { dir };
    const table = pkg.exports && typeof pkg.exports === "object" && Object.keys(pkg.exports).some((k) => k[0] === ".") ? pkg.exports : { ".": pkg.exports };
    const dotted = (p) => (typeof p === "string" ? (p.startsWith("./") ? p : `./${p}`) : undefined);
    for (const [key, value] of Object.entries(table)) {
      const target = pick(value, exists) ?? (key === "." ? ["source", "types", "module", "main"].map((k) => dotted(pkg[k])).find((p) => p && exists(p)) : undefined);
      if (target) (entry.exports ??= {})[key] = at(target);
    }
    packages[pkg.name] = entry;
  }
  return {
    // A nested scope with no paths of its own still blocks the parent's, as in TypeScript, so keep it.
    scopes: [...scopes.values()].filter((s) => s.dir !== "" || Object.keys(s.paths).length || s.baseUrl !== undefined),
    packages,
    // Without the generated file, or writing it would make it out of date.
    files: files.filter((f) => SOURCE.test(f) && path.posix.basename(f) !== GENERATED),
  };
}

function fits(pattern, file) {
  const star = pattern.indexOf("*");
  return file.length > pattern.length - 1 && file.startsWith(pattern.slice(0, star)) && file.endsWith(pattern.slice(star + 1));
}
