// Pure logic: no Biome or Node APIs, because this file runs inside Biome's JS engine (no fs, process or console).

// What TypeScript tries for a path without an extension, in its order, then what other tools add.
const EXTS = ["ts", "tsx", "d.ts", "js", "jsx"];
const MORE = ["mts", "cts", "mjs", "cjs", "json", "vue", "svelte", "astro"];
const KNOWN_EXT = /\.(?:[cm]?[jt]sx?|json|vue|svelte|astro|css|scss|less|svg|png|graphql|gql|md|mdx|wasm|node)$/;
// TypeScript lets you write the output extension for a source file: "./a.js" means a.ts.
const JS_TO_TS = { js: ["ts", "tsx", "d.ts", "js", "jsx"], jsx: ["tsx", "jsx"], mjs: ["mts", "mjs"], cjs: ["cts", "cjs"] };

export const slash = (p) => p.replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`);

/** Join and normalise. Returns undefined when the path climbs above the root. */
export function join(dir, rel) {
  const out = dir ? dir.split("/") : [];
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

export const dirname = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Tidy a glob and refuse the forms that would match nothing without saying so. */
export function cleanGlob(glob, where) {
  const bad = (why) => new Error(`boundaries: ${where}: glob "${glob}" ${why}`);
  if (typeof glob !== "string" || !glob.trim()) throw new Error(`boundaries: ${where}: a glob must be a non-empty string`);
  if (glob.includes("\\")) throw bad('has a backslash. Use "/" on every system');
  if (glob.startsWith("/")) throw bad("starts with a slash. Globs start at the project folder");
  if (glob.startsWith("!")) throw bad("starts with \"!\", which is not supported. Put a more specific layer first instead");
  if (/(^|\/)\.\.(\/|$)/.test(glob)) throw bad('has "..". Set "root" to a folder above instead');
  const g = glob.replace(/^(?:\.\/)+/, "").replace(/\/$/, "/**");
  // A plain folder name means everything in it. One with a dot, such as "src/v1.2" or ".storybook", may be a folder or a file.
  return /[*?{]/.test(g) || /\.[^/]+$/.test(g) ? g : `${g}/**`;
}

/** Glob to the source of a RegExp: ** * ? {a,b}. Brackets and parentheses are literal, because routers use them in names. */
function globSource(g) {
  let re = "";
  let braces = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          re += "(?:[^/]+/)*";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      braces++;
      re += "(?:";
    } else if (c === "}" && braces) {
      braces--;
      re += ")";
    } else if (c === "," && braces) re += "|";
    else re += c.replace(/[.+^$()|\\[\]}]/g, "\\$&");
  }
  if (braces) throw new Error(`boundaries: unclosed "{" in glob "${g}"`);
  return re;
}

export const globToRegExp = (glob) => new RegExp(`^${globSource(glob)}$`);

/** Regular expressions are slow in Biome's engine, so the common "folder/**" is a prefix test. */
function compileGlob(raw, where, isolate) {
  const g = cleanGlob(raw, where);
  const re = globToRegExp(g);
  const folder = g.endsWith("/**");
  const prefix = folder && !/[*?{]/.test(g.slice(0, -3)) ? g.slice(0, -2) : undefined;
  let instance;
  if (isolate) {
    // The part up to the last folder with a wildcard in it tells one isolated folder from the next.
    const parts = g.split("/");
    const lastWith = (re) => parts.slice(0, -1).findLastIndex((p) => p !== "**" && re.test(p));
    // Braces usually name kinds of folder inside each part, so they count only when there is no other wildcard.
    const last = lastWith(/[*?]/) >= 0 ? lastWith(/[*?]/) : lastWith(/\{/);
    if (last < 0) throw new Error(`boundaries: ${where}: isolate needs a glob with one folder per part, such as "src/features/*/**", not "${raw}"`);
    instance = new RegExp(`^(${globSource(parts.slice(0, last + 1).join("/"))})/`);
  }
  const plain = !/[*?{]/.test(g);
  return {
    glob: raw,
    folder, // the file's own name and extension make no difference
    test: plain ? (p) => p === g || p.startsWith(`${g}/`) : prefix === undefined ? (p) => re.test(p) : (p) => p.startsWith(prefix) && p.length > prefix.length,
    instance: (file) => instance?.exec(file)?.[1],
  };
}

const SEVERITIES = ["error", "warning", "information", "hint"];
const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function keys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`boundaries: unknown option "${k}" in ${where}. Known: ${allowed.join(", ")}`);
  }
}

/** Validate the config once and turn it into something quick to evaluate. Throws on mistakes. */
export function compile(config, project = {}) {
  if (!config || typeof config !== "object") throw new Error("boundaries: pass a config object");
  keys(config, ["root", "layers", "rules", "default", "severity", "typeImports", "aliases", "external", "callees", "message"], "the config");
  const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string" && x);
  if (config.layers !== undefined && !plain(config.layers)) throw new Error('boundaries: layers must be an object of names and globs, such as { domain: "src/domain/**" }');
  if (config.rules !== undefined && !Array.isArray(config.rules)) throw new Error("boundaries: rules must be a list, such as [{ from: \"app\", allow: \"shared\" }]");
  if (config.callees !== undefined && !strings(config.callees)) throw new Error('boundaries: callees must be a list of names, such as ["jest.mock"]');
  if (config.external !== undefined && typeof config.external !== "string" && !strings(config.external)) throw new Error('boundaries: external must be a glob or a list of globs, such as ["$app/**"]');
  for (const [key, value] of Object.entries(plain(config.aliases) ? config.aliases : {})) {
    if (typeof value !== "string" && !strings(value)) throw new Error(`boundaries: aliases: "${key}" must lead to a path or a list of paths, such as "src/*"`);
  }
  if (config.aliases !== undefined && !plain(config.aliases)) throw new Error('boundaries: aliases must be an object, such as { "@/*": "src/*" }');
  if (config.message !== undefined && typeof config.message !== "string") throw new Error("boundaries: message must be text");
  const layers = [];
  for (const [name, raw] of Object.entries(config.layers ?? {})) {
    const def = typeof raw === "string" || Array.isArray(raw) ? { files: raw } : raw;
    const where = `layer "${name}"`;
    if (!def || typeof def !== "object") throw new Error(`boundaries: ${where} must be a glob, a list of globs or an object`);
    keys(def, ["files", "isolate", "allowEmpty"], where);
    for (const k of ["isolate", "allowEmpty"]) if (def[k] !== undefined && typeof def[k] !== "boolean") throw new Error(`boundaries: ${where}: ${k} must be true or false`);
    const globs = list(def.files);
    if (!globs.length) throw new Error(`boundaries: ${where} has no globs`);
    layers.push({ name, isolate: def.isolate === true, allowEmpty: def.allowEmpty === true, globs: globs.map((g) => compileGlob(g, where, def.isolate === true)) });
  }
  if (!layers.length) throw new Error("boundaries: define at least one layer");
  const names = layers.map((l) => l.name);
  const check = (v, where) =>
    list(v).map((n) => {
      if (n !== "*" && !names.includes(n)) throw new Error(`boundaries: ${where} names unknown layer "${n}". Layers: ${names.join(", ")}`);
      return n;
    });
  if (config.severity !== undefined && !SEVERITIES.includes(config.severity)) throw new Error(`boundaries: severity must be one of ${SEVERITIES.join(", ")}`);
  const fallback = config.default ?? "deny";
  if (fallback !== "deny" && fallback !== "allow") throw new Error(`boundaries: default must be "allow" or "deny"`);
  const typeImports = config.typeImports ?? "check";
  if (typeImports !== "check" && typeImports !== "ignore") throw new Error(`boundaries: typeImports must be "check" or "ignore"`);
  const rules = (config.rules ?? []).map((r, i) => {
    if (!plain(r)) throw new Error(`boundaries: rules[${i}] must be an object, such as { from: "app", allow: "shared" }`);
    keys(r, ["from", "allow", "deny", "kind", "message"], `rules[${i}]`);
    if (r.message !== undefined && typeof r.message !== "string") throw new Error(`boundaries: rules[${i}].message must be text`);
    if (r.kind && r.kind !== "type" && r.kind !== "value") throw new Error(`boundaries: rules[${i}].kind must be "type" or "value"`);
    if (r.from === undefined) throw new Error(`boundaries: rules[${i}] needs "from"`);
    return {
      from: check(r.from, `rules[${i}].from`),
      allow: check(r.allow, `rules[${i}].allow`),
      deny: check(r.deny, `rules[${i}].deny`),
      kind: r.kind,
      message: r.message,
    };
  });
  const scopes = (project.scopes ?? []).map((s) => ({ ...s, paths: Object.entries(s.paths ?? {}).map(splitStar) }));
  // Nearest scope first.
  scopes.sort((a, b) => b.dir.length - a.dir.length);
  return {
    layers,
    rules,
    fallback,
    typeImports,
    message: config.message,
    severity: config.severity ?? "error",
    callees: [...new Set(["require", ...(config.callees ?? [])])],
    aliases: Object.entries(config.aliases ?? {}).map(splitStar),
    scopes,
    // Nearest package.json first, as Node does for "#" imports.
    imports: (project.imports ?? []).map((s) => ({ dir: s.dir, entries: Object.entries(s.imports).map(splitStar) })).sort((a, b) => b.dir.length - a.dir.length),
    dependencies: new Set(project.dependencies),
    external: list(config.external).map((g) => globToRegExp(g)),
    packages: Object.fromEntries(Object.entries(project.packages ?? {}).map(([name, p]) => [name, { dir: p.dir, elsewhere: p.elsewhere, here: p.here ?? [], requires: Object.entries(p.requires ?? {}).map(splitStar), exports: Object.entries(p.exports ?? {}).map(splitStar) }])),
    files: new Set(project.files),
    folders: project.folders ?? [], // folders that hold only pictures, styles and other files that are not code
    shadowed: project.shadowed ?? {},
    reachedCache: new Map(),
    anyCase: false, // set for a Windows drive, where Src/A.ts and src/a.ts are one file
    layerCache: new Map(),
    pathCache: new Map(),
    aliveCache: new Map(),
  };
}

function splitStar([key, targets]) {
  const star = key.indexOf("*");
  return { key, star: star >= 0, prefix: star < 0 ? key : key.slice(0, star), suffix: star < 0 ? "" : key.slice(star + 1), targets: list(targets) };
}

function find(c, files, one) {
  for (const layer of c.layers) {
    for (const g of layer.globs) {
      for (const file of g.folder ? one : files) {
        if (g.test(file)) return { name: layer.name, isolate: layer.isolate, instance: g.instance(file) };
      }
    }
  }
}

/** The layer of a root-relative file, or undefined. First matching layer wins. */
export function layerOf(c, file) {
  if (!c.layerCache.has(file)) c.layerCache.set(file, find(c, [file], [file]));
  return c.layerCache.get(file);
}

/** Every file a path could mean, in the order TypeScript tries them. */
export function candidates(path) {
  // "./", "." and "../x/" can only be a folder. A path ending in "/" says so.
  const base = path.replace(/\/$/, "");
  const index = (exts) => exts.map((e) => (base ? `${base}/index.${e}` : `index.${e}`));
  if (path.endsWith("/") || path === "") return [...index(EXTS), ...index(MORE)];
  const out = [];
  const ext = /\.([cm]?jsx?)$/.exec(path);
  if (ext) for (const e of JS_TO_TS[ext[1]]) out.push(path.slice(0, -ext[1].length) + e);
  else if (KNOWN_EXT.test(path)) out.push(path);
  for (const e of EXTS) out.push(`${path}.${e}`);
  out.push(...index(EXTS));
  for (const e of MORE) out.push(`${path}.${e}`);
  out.push(...index(MORE));
  if (/\.[^/.]+$/.test(path)) out.push(path); // any other kind of file
  return out;
}

function matchAlias(entries, spec) {
  let best;
  for (const e of entries) {
    if (e.star ? spec.startsWith(e.prefix) && spec.endsWith(e.suffix) && spec.length >= e.prefix.length + e.suffix.length : spec === e.key) {
      if (!best || !e.star || (best.star && e.prefix.length > best.prefix.length)) best = e;
    }
  }
  if (!best) return undefined;
  const mid = best.star ? spec.slice(best.prefix.length, spec.length - best.suffix.length) : "";
  return { key: best.key, entry: best, paths: best.targets.map((t) => t.replace("*", () => mid)) };
}

/**
 * Where a specifier may point, in the order to try. `sure` is false when the same text could also be an npm package,
 * so that only a file that really exists counts.
 */
export function targets(c, fromFile, spec, form = "import") {
  const at = (p) => join("", p);
  const known = (paths) => paths.map(at).filter((p) => p !== undefined);
  if (/^\.\.?(?:\/|$)/.test(spec)) {
    const p = join(dirname(fromFile), spec);
    const folder = /(?:^|\/)\.\.?$|\/$/.test(spec);
    return p === undefined ? [] : [{ paths: [folder ? `${p}/` : p], sure: true }];
  }
  const out = [];
  const inline = matchAlias(c.aliases, spec);
  if (inline) out.push({ paths: known(inline.paths), sure: true, alias: inline });
  const around = (s) => s.dir === "" || fromFile.startsWith(`${s.dir}/`);
  const scope = c.scopes.find(around);
  const hit = scope && matchAlias(scope.paths, spec);
  // TypeScript looks in node_modules when a tsconfig path finds no file. Vite's aliases, given in the config, do not.
  if (hit) out.push({ paths: known(hit.paths), sure: hit.key !== "*", alias: hit, fallback: true });
  const own = spec[0] === "#" && matchAlias(c.imports.find(around)?.entries ?? [], spec);
  if (own) out.push({ paths: known(own.paths), sure: true, alias: own });
  if (spec[0] === "/" && !out.length) {
    // Vite reads this from the folder of the app, which is one of the folders above the file. Often it is a public asset.
    const dirs = fromFile.split("/").slice(0, -1);
    return [{ paths: [...dirs.map((_, i) => dirs.slice(0, dirs.length - i).join("/") + spec), spec.slice(1)], sure: false }];
  }
  const parts = spec.split("/");
  const name = spec[0] === "@" ? parts.slice(0, 2).join("/") : parts[0];
  const pkg = ownPackage(c, name, fromFile);
  if (pkg) {
    const sub = spec.slice(name.length + 1);
    const key = sub ? `./${sub}` : ".";
    const exported = (form === "require" && matchAlias(pkg.requires, key)) || matchAlias(pkg.exports, key);
    if (exported) out.push({ paths: known(exported.paths), sure: true });
    else out.push({ paths: known(sub ? [`${pkg.dir}/${sub}`, `${pkg.dir}/src/${sub}`] : [`${pkg.dir}/src/index`, `${pkg.dir}/index`]), sure: true, pkg });
  }
  if (scope?.baseUrl !== undefined) {
    const p = join(scope.baseUrl, spec);
    if (p !== undefined) out.push({ paths: [p], sure: false });
  }
  return out;
}

/**
 * The project's own package of this name, unless the nearest package.json above the file that asks for the name
 * means the published one.
 */
function ownPackage(c, name, fromFile) {
  const pkg = Object.hasOwn(c.packages, name) ? c.packages[name] : undefined;
  if (!pkg?.elsewhere) return pkg;
  const nearest = (dirs) => dirs.reduce((best, d) => (d === "" || fromFile.startsWith(`${d}/`) ? Math.max(best, d.length) : best), -1);
  return nearest(pkg.elsewhere) > nearest(pkg.here) ? undefined : pkg;
}

/** True when some file of the project lies where the alias points, so that a miss is a file git ignores and not a typo. */
function alive(c, alias) {
  if (!c.aliveCache.has(alias.entry)) {
    const starts = alias.entry.targets.map((t) => join("", t.split("*")[0].replace(/[^/]*$/, "")));
    const under = (start) => start === "" || [...c.files].some((f) => f.startsWith(`${start}/`)) || c.folders.some((d) => d === start || d.startsWith(`${start}/`));
    c.aliveCache.set(alias.entry, starts.some((start) => start !== undefined && under(start)));
  }
  return c.aliveCache.get(alias.entry);
}

function layered(c, pkg) {
  if (!c.aliveCache.has(pkg)) c.aliveCache.set(pkg, [...c.files].some((f) => (pkg.dir === "" || f.startsWith(`${pkg.dir}/`)) && layerOf(c, f)));
  return c.aliveCache.get(pkg);
}

// Node's own modules, which may be imported without "node:".
const BUILTIN = new Set(
  // A name with a path after it counts only for the few that exist, or a folder called "events" would pass for Node's.
  "assert/strict dns/promises fs/promises inspector/promises path/posix path/win32 readline/promises stream/consumers stream/promises stream/web timers/promises util/types assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split(" "),
);

/** Known to be somebody else's: a declared dependency, a module of the runtime, a URL, or listed as external. */
/** Listed by a package.json in the file's folder or one above it, which is where Node and TypeScript look. */
function declaredAbove(c, spec, fromFile) {
  const parts = spec.split("/");
  const name = spec[0] === "@" ? parts.slice(0, 2).join("/") : parts[0];
  return (c.shadowed[name] ?? []).some((dir) => dir === "" || fromFile.startsWith(`${dir}/`));
}

/**
 * True when the path the alias gives leads into a folder of the project, below the alias's own fixed part: then the missing
 * file is one git ignores or one made since sync, not a sign that the name means an npm package.
 */
function reached(c, place) {
  return place.paths.some((p) => {
    const fixed = place.alias.entry.targets.map((t) => join("", t.split("*")[0].replace(/[^/]*$/, ""))).filter((d) => d !== undefined);
    for (let dir = dirname(p); dir && !fixed.some((f) => dir === f || f.startsWith(`${dir}/`)); dir = dirname(dir)) {
      if (!c.reachedCache.has(dir)) c.reachedCache.set(dir, [...c.files].some((f) => f.startsWith(`${dir}/`)) || c.folders.some((d) => d === dir || d.startsWith(`${dir}/`)));
      if (c.reachedCache.get(dir)) return true;
    }
    return false;
  });
}

/** A dependency in some package.json, and not the project's own package of that name for this file. */
function declared(c, spec, fromFile) {
  const parts = spec.split("/");
  const name = spec[0] === "@" ? parts.slice(0, 2).join("/") : parts[0];
  return c.dependencies.has(name) && !ownPackage(c, name, fromFile);
}

function isExternal(c, spec, fromFile) {
  return /^[a-z][a-z0-9+.-]*:/i.test(spec) || spec[0] === "/" || BUILTIN.has(spec) || declared(c, spec, fromFile) || c.external.some((re) => re.test(spec));
}

/**
 * The layers an import may reach. One, when the file is in the list that sync wrote. Otherwise, for a file made since
 * or one git ignores, every place it could be, so that a forbidden one is not missed.
 */
export function resolveLayers(c, fromFile, spec, form) {
  return trace(c, fromFile, spec, form) ?? [];
}

/** The same, or undefined when nothing tells where the import leads. */
function trace(c, fromFile, spec, form) {
  // "./a.svg?url" and "css-loader!./a.css", but keep "#internal".
  const bare = spec.slice(spec.lastIndexOf("!") + 1).replace(/(?!^)[?#].*$/, "");
  const places = targets(c, fromFile, bare, form);
  for (const { paths } of places) {
    for (const p of paths) {
      for (const file of candidates(p)) {
        if (c.files.has(file)) return [layerOf(c, file)].filter(Boolean);
        const other = c.anyCase && listed(c, file);
        if (other && other !== file) return [layerOf(c, other)].filter(Boolean);
      }
    }
  }
  const guess = places.find((place) => place.sure);
  // "@acme/*" in tsconfig and the npm package @acme/design-system: no file of ours, so it is the package.
  if (guess?.fallback && declared(c, bare, fromFile) && declaredAbove(c, bare, fromFile) && !reached(c, guess)) return [];
  const layers = guess ? guess.paths.map((p) => firstLayer(c, p)).filter(Boolean) : [];
  // Nothing to miss in a workspace package that no layer reaches into.
  if (guess?.pkg && !layers.length && !layered(c, guess.pkg)) return layers;
  if (layers.length || /^\.\.?(?:\/|$)/.test(bare) || (guess?.alias && alive(c, guess.alias)) || isExternal(c, bare, fromFile)) return layers;
  return undefined;
}

// A stylesheet or a picture is that file and nothing else. "./theme.css" is not guessed to be theme.css.tsx.
const ASSET = /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|otf|mp[34]|webm|wav|ogg|pdf|txt|csv|ya?ml|toml|html?|graphql|gql|md|mdx|wasm|node|json)$/i;

/** True when some file or folder sync listed lies inside this path, so that it is a folder. */
function isFolder(c, path) {
  if (!c.dirs) {
    c.dirs = new Set(c.folders);
    for (const f of [...c.files, ...c.folders]) for (let d = dirname(f); d && !c.dirs.has(`${d}\0`); d = dirname(d)) c.dirs.add(d).add(`${d}\0`);
  }
  return c.dirs.has(path);
}

function firstLayer(c, path) {
  if (!c.pathCache.has(path)) {
    const base = path.replace(/\/$/, "");
    // Not in the list, so git ignores it. "../graphql.generated" names a file, "../generated" may name a folder, and "../x/" does.
    const folder = path.endsWith("/") || isFolder(c, base);
    const one = folder ? [`${base}/index.ts`] : /\.[^/.]+$/.test(base) ? [`${base}.ts`] : [`${base}.ts`, `${base}/index.ts`];
    c.pathCache.set(path, find(c, ASSET.test(base) ? [base] : candidates(path), one));
  }
  return c.pathCache.get(path);
}

/** Undefined when the import is allowed, otherwise the rule that forbids it. Later rules win. */
export function verdict(c, from, to, kind) {
  const same = from.name === to.name;
  if (same && !(from.isolate && from.instance !== to.instance)) return undefined;
  // Two folders of one isolated layer stay apart whatever the default is. Only a rule that names the layer in both "from" and
  // "allow" joins them: { from: "*", allow: "entities" } is meant for the other layers.
  let allowed = !same && c.fallback === "allow";
  let by;
  const has = (names, n) => names.includes(n) || names.includes("*");
  for (const r of c.rules) {
    if (!has(r.from, from.name) || (r.kind && r.kind !== kind)) continue;
    if (has(r.deny, to.name)) {
      allowed = false;
      by = r;
    } else if (same ? r.from.includes(from.name) && r.allow.includes(to.name) : has(r.allow, to.name)) {
      allowed = true;
      by = undefined;
    }
  }
  return allowed ? undefined : { rule: by };
}

/** Message for a forbidden import, or undefined. `file` is relative to the root. */
export function check(c, file, spec, kind, form) {
  if (kind === "type" && c.typeImports === "ignore") return undefined;
  const from = layerOf(c, file);
  if (!from) return undefined;
  let first;
  for (const layer of resolveLayers(c, file, spec, form)) {
    const v = verdict(c, from, layer, kind);
    if (v) {
      first = { v, layer };
      break;
    }
  }
  if (!first) return undefined;
  const { v, layer } = first;
  const name = (l) => (l.isolate ? `"${l.name}" (${l.instance})` : `"${l.name}"`);
  const custom = v.rule?.message ?? c.message;
  const what = `Layer ${name(from)} may not import ${kind === "type" ? "types from " : ""}layer ${name(layer)}.`;
  return `${what} Import: "${spec}".${custom ? ` ${custom}` : ""}`;
}

/**
 * A message when nothing tells where an import leads: no file, no layer and no declared dependency. Passing it in
 * silence would look like a clean result.
 */
export function unseen(c, file, spec, kind, form) {
  if (kind === "type" && c.typeImports === "ignore") return undefined;
  if (!layerOf(c, file) || trace(c, file, spec, form)) return undefined;
  return `Boundaries cannot tell where "${spec}" leads, so it was not checked. If it is part of this project, add it to "aliases" in the config. If not, add it to "external", or to the dependencies in package.json. Then run "npx biome-boundaries sync".`;
}

/** The file as sync listed it. On Windows a path can arrive in another case than on disk, as from `biome check SRC`. */
export function listed(c, file) {
  if (c.files.has(file)) return file;
  c.lower ??= new Map([...c.files].map((f) => [f.toLowerCase(), f]));
  return c.lower.get(file.toLowerCase()) ?? file;
}

/** Root-relative path, or undefined when the file is outside the root. */
export function relativeTo(root, abs) {
  const p = slash(abs);
  if (p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  // Windows paths can arrive in another case than the one the plugin was loaded with.
  return root[1] === ":" && p.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? p.slice(root.length + 1) : undefined;
}
