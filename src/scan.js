// Reads what a Biome plugin cannot: which files exist, tsconfig "paths", package.json "imports" and workspace packages.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { candidates, globToRegExp } from "./core.js";

const SOURCE = /\.(?:[cm]?[jt]sx?|json|vue|svelte|astro)$/;
const DEPENDENCIES = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
// The conditions TypeScript uses when it resolves a package, plus any listed in tsconfig "customConditions".
const CONDITIONS = ["types", "import", "require", "node", "module-sync", "default"];

/** JSON with comments and trailing commas. String aware, because "@/*" looks like a comment. */
export function parseJsonc(text) {
  const out = text.replace(/^\uFEFF/, "").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : " "));
  return JSON.parse(out.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m === "," ? "" : m)));
}

const rel = (root, abs) => path.relative(root, abs).replace(/\\/g, "/");
const dirOf = (file) => (file.includes("/") ? path.posix.dirname(file) : "");

// Only the repository's own ignore files, not a developer's personal ones, so that every machine writes the same file.
const SHARED = ["-c", "core.excludesFile="];

/** Every file of the project that git does not ignore, or every file outside node_modules when there is no git. */
export function listFiles(root, warn = () => {}) {
  const git = (...args) => execFileSync("git", [...SHARED, "ls-files", "-z", ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
  let files;
  try {
    const deleted = new Set(git("--deleted"));
    files = git("--cached", "--others", "--exclude-standard").filter((f) => !deleted.has(f));
  } catch (e) {
    // The list then differs from one made where git runs, and "sync --check" there would call this one out of date.
    if (insideRepository(root)) warn("git could not list the files, so those that .gitignore leaves out are listed as well");
  }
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

function insideRepository(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return true;
    if (at === path.dirname(at)) return false;
  }
}

/** Which of these folders, relative to the root, git ignores. Without git, the ones that are there. */
export function ignoredFolders(root, dirs) {
  if (!dirs.length) return [];
  try {
    const out = execFileSync("git", [...SHARED, "check-ignore", "--no-index", "-z", "--stdin"], { cwd: root, input: dirs.map((d) => `${d}/\0`).join(""), encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
    return out.split("\0").filter(Boolean).map((d) => d.replace(/\/$/, ""));
  } catch (e) {
    if (e.status === 1) return []; // none of them
    return dirs.filter((d) => existsSync(path.join(root, d)));
  }
}

/** The folder an alias target starts in: "generated/*" and "generated/index.ts" both give "generated". */
export const targetFolder = (t) => String(t).replace(/^\.\//, "").split("*")[0].replace(/[^/]*$/, "").replace(/\/$/, "");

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
    else warn(`could not find "${ext}", extended by ${rel(root, file)}${/^[.\\/]/.test(ext) ? "" : ". If it is a package, install the dependencies first"}`);
  }
  const o = json?.compilerOptions ?? {};
  // null switches an inherited setting off.
  if (o.baseUrl === null) delete result.baseUrl;
  else if (typeof o.baseUrl === "string") result.baseUrl = resolve(o.baseUrl);
  if (Array.isArray(o.customConditions)) result.customConditions = o.customConditions.filter((c) => typeof c === "string");
  if (o.paths === null) delete result.paths;
  else if (o.paths && typeof o.paths === "object") Object.assign(result, { paths: o.paths, pathsDir: dir });
  return result;
}

/** Targets relative to the root. They count from baseUrl if there is one, wherever the paths were written. */
function aliasesOf(root, file, warn) {
  const leaf = path.dirname(file);
  const { baseUrl, paths, pathsDir, customConditions } = readTsconfig(root, file, warn);
  const at = (t) => rel(root, path.resolve(baseUrl ?? pathsDir, t.replace(/^\$\{configDir\}/, () => leaf)));
  return {
    customConditions: customConditions ?? [],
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
 * [folder, config file] pairs. A folder gets its own aliases from a tsconfig.json or jsconfig.json, and from configs
 * with other names that it references, as Vite sets up. At the top, any name will do when there is no such file,
 * because an Nx workspace has only a tsconfig.base.json there.
 */
function tsconfigs(files, read) {
  const all = files.filter((f) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(f));
  const out = [];
  for (const dir of new Set(["", ...all.map(dirOf)])) {
    const at = (name) => path.posix.join(dir, name);
    const main = [at("tsconfig.json"), at("jsconfig.json")].find((f) => all.includes(f));
    if (!main) {
      if (dir === "") out.push(...all.filter((f) => dirOf(f) === "").map((f) => [dir, f]));
      continue;
    }
    out.push([dir, main]);
    for (const ref of [read(main)?.references ?? []].flat()) {
      const f = typeof ref?.path === "string" ? at(ref.path) : "";
      // A reference to a folder, or to its tsconfig.json, is another project with aliases of its own.
      if (/\.json$/.test(f) && !/(^|\/)tsconfig\.json$/.test(f) && files.includes(f)) out.push([dir, f]);
    }
  }
  return out;
}

/** The first target in an exports/imports value that passes `exists`, taking conditions in the order the package lists them, as Node and TypeScript do. */
function pick(value, exists, active = CONDITIONS) {
  if (typeof value === "string") return exists(value) ? value : undefined;
  if (Array.isArray(value)) return value.map((v) => pick(v, exists, active)).find(Boolean);
  if (value && typeof value === "object") {
    return Object.keys(value).filter((c) => active.includes(c)).map((c) => pick(value[c], exists, active)).find(Boolean);
  }
}

/**
 * Says whether a folder is one of the project's own packages, and where it belongs: the folders that list it or ask for it, "" for the
 * whole project. Packages are listed in "workspaces", pnpm-workspace.yaml or lerna.json, which need not be at the top, or named by a
 * dependency on a folder or on "workspace:". Any other package.json is a fixture or an example, even if it is called "react".
 */
function localPackages(root, files, read) {
  const groups = [];
  const linked = new Map();
  const named = new Map();
  const add = (map, key, dir) => map.set(key, [...(map.get(key) ?? []), dir]);
  const shared = (a, b) => {
    const [x, y] = [a.split("/"), b.split("/")];
    return x.slice(0, x.findIndex((part, i) => part !== y[i]) >>> 0).join("/");
  };
  for (const f of files.filter((f) => /(^|\/)(?:package\.json|pnpm-workspace\.yaml|lerna\.json)$/.test(f))) {
    const dir = dirOf(f);
    let globs;
    if (f.endsWith(".yaml")) globs = pnpmPackages(readFileSync(path.join(root, f), "utf8"));
    // Lerna without a list of its own looks in packages/, unless the package manager's workspaces say where.
    else if (f.endsWith("lerna.json")) globs = read(f)?.packages ?? (read(path.posix.join(dir, "package.json"))?.workspaces ? [] : ["packages/*"]);
    else {
      const pkg = read(f);
      const own = pkg?.workspaces;
      globs = Array.isArray(own) ? own : (own?.packages ?? []);
      for (const kind of DEPENDENCIES) {
        for (const [name, version] of Object.entries(pkg?.[kind] ?? {})) {
          const to = /^(?:file|link|portal):(.+)$/.exec(version)?.[1];
          if (to) add(linked, path.posix.join(dir, to.replace(/\/$/, "")), dir);
          // "workspace:" can only mean a package of this repository, whoever lists the workspaces.
          if (/^workspace:/.test(version)) add(named, realName(version) ?? name, dir);
        }
      }
    }
    globs = [globs].flat().filter((g) => typeof g === "string");
    if (globs.length) groups.push({ dir, inside: globs.filter((g) => g[0] !== "!").map(memberGlob), outside: globs.filter((g) => g[0] === "!").map(memberGlob) });
  }
  return (dir, name) => {
    const member = (g) => {
      if (g.dir && !dir.startsWith(`${g.dir}/`)) return false;
      const below = g.dir ? dir.slice(g.dir.length + 1) : dir;
      return g.inside.some((re) => re.test(below)) && !g.outside.some((re) => re.test(below));
    };
    // For "workspace:", the folder that holds both the package and whoever asked for it.
    const homes = [...(linked.get(dir) ?? []), ...(named.get(name) ?? []).map((from) => shared(from, dir)), ...groups.filter(member).map((g) => g.dir)];
    return homes.length ? homes : undefined;
  };
}

/** The package behind an alias: "workspace:@acme/b@*" means @acme/b. "npm:@acme/b@1" is the published one, not ours. */
const realName = (version) => (typeof version === "string" ? /^workspace:((?:@[^/@]+\/)?[^/@]+)@/.exec(version)?.[1] : undefined);

/** The "packages" list of a pnpm-workspace.yaml, in either YAML list style. */
function pnpmPackages(text) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^(["']?)packages\1[ \t]*:/.test(l));
  if (start < 0) return [];
  const rest = lines[start].replace(/^[^:]*:/, "");
  const value = (v) => /^"([^"]*)"|^'([^']*)'/.exec(v)?.slice(1).find((x) => x !== undefined) ?? v.replace(/\s+#.*$/, "").trim();
  if (/^\s*\[/.test(rest)) {
    const inline = [rest, ...lines.slice(start + 1)].join("\n").replace(/^\s*\[/, "");
    return [...inline.slice(0, inline.search(/\](?=\s*(?:#|\n|$))/)).matchAll(/"[^"]*"|'[^']*'|[^\s,"'][^,]*/g)].map((m) => value(m[0].trim()));
  }
  const out = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) out.push(value(item[1].trim()));
    else if (line.trim() && !/^\s*#/.test(line)) break;
  }
  return out;
}

/** A workspace glob as ours: +(a|b) becomes {a,b}. */
const memberGlob = (g) => globToRegExp(g.replace(/^!/, "").replace(/^\.\//, "").replace(/\/$/, "").replace(/[@+?*]\(([^()]*)\)/g, (_, list) => `{${list.replace(/\|/g, ",")}}`));

export const GENERATED = "boundaries.generated.mjs";

/** @returns {{ scopes: object[], imports: object[], packages: object, dependencies: string[], files: string[] }} paths relative to `root`, with "/" */
export function scan(root, { warn = () => {}, files = listFiles(root, warn) } = {}) {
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
  const active = [...CONDITIONS];
  for (const [dir, f] of tsconfigs(files, read)) {
    const { paths, baseUrl, customConditions } = aliasesOf(root, path.join(root, f), warn);
    for (const c of customConditions) if (!active.includes(c)) active.push(c);
    const s = scope(dir);
    s.paths = { ...paths, ...s.paths };
    if (baseUrl !== undefined) s.baseUrl ??= baseUrl;
  }

  const isLocal = localPackages(root, files, read);
  const imports = [];
  const dependencies = new Set();
  const packages = {};
  const aliased = [];
  const declaredIn = new Map(); // name -> the folders whose package.json lists it
  const asked = new Map(); // name -> who depends on it, and whether on a folder of this repository
  const homesOf = new Map(); // package -> the folders it belongs to
  for (const f of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    const dir = dirOf(f);
    const pkg = read(f);
    if (!pkg || typeof pkg !== "object") continue;
    const at = (p) => path.posix.join(dir, p);
    // A pattern counts when some file fits it.
    const exists = (p) => p.startsWith("./") && (p.includes("*") ? files.some((file) => fits(at(p), file)) : has.has(at(p)));
    const own = {};
    for (const [key, value] of Object.entries(pkg.imports ?? {})) {
      // One that leads to no file is kept, so that using it is reported and not passed over.
      const target = pick(value, exists, active) ?? pick(value, (p) => p.startsWith("./"), active);
      if (target) own[key] = [at(target)];
      else if (pick(value, () => true, active)) dependencies.add(key.split("/")[0]);
    }
    imports.push({ dir, imports: own });
    for (const kind of DEPENDENCIES) {
      for (const [name, version] of Object.entries(pkg[kind] ?? {})) {
        dependencies.add(name);
        declaredIn.set(name, [...(declaredIn.get(name) ?? []), dir]);
        if (realName(version)) aliased.push([name, realName(version)]);
        // A peer range installs nothing, so it does not say which copy the folder gets.
        if (kind !== "peerDependencies") asked.set(name, [...(asked.get(name) ?? []), { dir, ours: /^(?:workspace|file|link|portal):/.test(version) }]);
        // @types/estree stands for "estree", and @types/babel__core for "@babel/core".
        const typed = /^@types\/(?:(.+)__)?(.+)$/.exec(name);
        if (typed) dependencies.add(typed[1] ? `@${typed[1]}/${typed[2]}` : typed[2]);
      }
    }
    // The top package counts when it has "exports": then its own files may import it by name, as Node and TypeScript allow.
    const homes = dir === "" ? (pkg.exports !== undefined ? [""] : undefined) : isLocal(dir, pkg.name);
    if (!pkg.name || typeof pkg.name !== "string" || homes === undefined) continue;
    const entry = { dir };
    homesOf.set(entry, homes);
    const table = pkg.exports && typeof pkg.exports === "object" && Object.keys(pkg.exports).some((k) => k[0] === ".") ? pkg.exports : { ".": pkg.exports };
    const dotted = (p) => (typeof p === "string" ? (p.startsWith("./") ? p : `./${p}`) : undefined);
    // "./dist/esm/admin.js" that is not built yet most likely comes from "./src/admin.ts".
    const source = (p) => {
      const rest = /^\.\/[^/]+\/(?:(?:esm|cjs|es|types|node|browser)\/)?(.+?)(?:\.d)?\.[cm]?[jt]sx?$/.exec(p)?.[1];
      return rest && !rest.includes("*") ? ["./src/", "./lib/", "./"].flatMap((d) => candidates(d + rest)).find((f) => has.has(at(f))) : undefined;
    };
    // import and export take the "import" condition, require() and import x = require() the "require" one.
    const forImport = active.filter((c) => c !== "require");
    const forRequire = active.filter((c) => c !== "import");
    for (const [key, value] of Object.entries(table)) {
      const choose = (conditions) => pick(value, exists, conditions) ?? pick(value, (p) => source(p), conditions) ?? (key === "." ? ["source", "types", "module", "main"].map((k) => dotted(pkg[k])).find((p) => p && (exists(p) || source(p))) : undefined);
      const [target, required] = [choose(forImport), choose(forRequire)].map((t) => t && at(exists(t) ? t : source(t)));
      if (target) (entry.exports ??= {})[key] = target;
      if (required && required !== target) (entry.requires ??= {})[key] = required;
    }
    // Two packages of one name: a test fixture is usually deeper than the real one.
    const before = packages[pkg.name];
    if (!before || before.dir.split("/").length > dir.split("/").length) packages[pkg.name] = entry;
  }
  // Only now, when every package.json has been read. One outside a package's folders that wants its name in a version from the
  // registry means the published one: a fixture with a workspace of its own may hold a package called "react". The askers that
  // mean ours are kept too, because for each importing file the nearest asker decides.
  for (const [name, entry] of Object.entries(packages)) {
    const inside = (d) => homesOf.get(entry).some((home) => home === "" || d === home || d.startsWith(`${home}/`));
    const wants = asked.get(name) ?? [];
    const elsewhere = wants.filter((w) => !w.ours && !inside(w.dir)).map((w) => w.dir);
    if (elsewhere.length) Object.assign(entry, { elsewhere, here: wants.filter((w) => w.ours || inside(w.dir)).map((w) => w.dir) });
  }
  // A second name for one of the project's own packages leads to the same files.
  for (const [alias, real] of aliased) if (Object.hasOwn(packages, real) && !Object.hasOwn(packages, alias)) packages[alias] = { dir: packages[real].dir, exports: packages[real].exports };
  // Where a bare name like "images/logo.png" can be a file of the project, the other kinds of file are needed as well.
  const open = [...scopes.values()].flatMap((s) => [s.baseUrl, ...(s.paths["*"] ?? []).map((t) => t.split("*")[0].replace(/\/$/, ""))]).filter((d) => d !== undefined && !d.startsWith(".."));
  const asset = (f) => open.some((d) => d === "" || f.startsWith(`${d}/`));
  const pathKeys = [...new Set([...scopes.values()].flatMap((s) => Object.keys(s.paths)))].filter((key) => key !== "*");
  const matches = (key, name) => (key.includes("*") ? `${name}/`.startsWith(key.split("*")[0]) || name.startsWith(key.split("*")[0]) : key === name || key.startsWith(`${name}/`));
  const codeFolders = new Set(files.filter((f) => SOURCE.test(f)).map(dirOf));
  // Aliases in tsconfig or package.json "imports" that lead to code git ignores, such as Panda's styled-system: known, not typos.
  // Whether git ignores a path does not depend on the code having been generated yet, so every machine writes the same file.
  const targets = [...scopes.values()].flatMap((s) => Object.values(s.paths).flat()).concat(imports.flatMap((i) => Object.values(i.imports).flat()));
  const empty = [...new Set(targets.map(targetFolder))].filter((d) => d && !d.startsWith("..") && !files.some((f) => f.startsWith(`${d}/`)));
  const generated = ignoredFolders(root, empty);
  return {
    // A nested scope with no paths of its own still blocks the parent's, as in TypeScript, so keep it.
    scopes: [...scopes.values()].filter((s) => s.dir !== "" || Object.keys(s.paths).length || s.baseUrl !== undefined),
    imports: imports.some((i) => Object.keys(i.imports).length) ? imports : [],
    packages,
    // A name that is always a package of ours is not a dependency. One that some folders take from the registry is both.
    dependencies: [...dependencies].filter((name) => !Object.hasOwn(packages, name) || packages[name].elsewhere).sort(),
    // A dependency that a tsconfig path also matches, such as "@acme/ui" under "@acme/*": which package.json files list it.
    shadowed: Object.fromEntries([...declaredIn].filter(([name]) => pathKeys.some((key) => matches(key, name))).map(([name, dirs]) => [name, [...new Set(dirs)].sort()])),
    // Without the generated file, or writing it would make it out of date.
    files: files.filter((f) => (SOURCE.test(f) || asset(f)) && path.posix.basename(f) !== GENERATED),
    // An alias may lead to a folder of pictures or styles, which the list above leaves out.
    folders: [...new Set([...files.filter((f) => !SOURCE.test(f)).map(dirOf), ...generated])].filter((d) => d && !codeFolders.has(d)).sort(),
  };
}

function fits(pattern, file) {
  const star = pattern.indexOf("*");
  return file.length > pattern.length - 1 && file.startsWith(pattern.slice(0, star)) && file.endsWith(pattern.slice(star + 1));
}
