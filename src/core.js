// Pure logic: no Biome or Node APIs, because this file runs inside Biome's JS engine (no fs, process or console).

const EXTS = ["ts", "tsx", "d.ts", "mts", "cts", "js", "jsx", "mjs", "cjs", "json", "vue", "svelte", "astro"];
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

/** Glob to RegExp: ** * ? {a,b} [abc]. Anchored at the project root. */
export function globToRegExp(glob) {
  const g = glob.replace(/^\.\//, "").replace(/\/$/, "/**");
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
    else if (c === "[") {
      const end = g.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        re += `[${g.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|\\\]}]/g, "\\$&");
  }
  if (braces) throw new Error(`boundaries: unclosed "{" in glob "${glob}"`);
  return new RegExp(`^${re}$`);
}

/** Regular expressions are slow in Biome's engine, so the common "folder/**" is a prefix test. */
function compileGlob(glob) {
  const re = globToRegExp(glob);
  const g = glob.replace(/^\.\//, "").replace(/\/$/, "/**");
  const folder = g.endsWith("/**");
  const prefix = folder && !/[*?{}[\]]/.test(g.slice(0, -3)) ? g.slice(0, -2) : undefined;
  return {
    folder, // the file's own name and extension make no difference
    test: prefix === undefined ? (p) => re.test(p) : (p) => p.startsWith(prefix) && p.length > prefix.length,
    depth: g.replace(/\/?\*\*.*$/, "").split("/").length,
  };
}

const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function keys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`boundaries: unknown option "${k}" in ${where}. Known: ${allowed.join(", ")}`);
  }
}

/** Validate the config once and turn it into something quick to evaluate. Throws on mistakes. */
export function compile(config) {
  if (!config || typeof config !== "object") throw new Error("boundaries: pass a config object");
  keys(config, ["root", "layers", "rules", "default", "severity", "typeImports", "aliases", "project", "callees", "message"], "the config");
  const layers = [];
  for (const [name, raw] of Object.entries(config.layers ?? {})) {
    const def = typeof raw === "string" || Array.isArray(raw) ? { files: raw } : raw;
    keys(def, ["files", "isolate"], `layer "${name}"`);
    const globs = list(def.files);
    if (!globs.length) throw new Error(`boundaries: layer "${name}" has no globs`);
    layers.push({
      name,
      isolate: def.isolate === true,
      globs: globs.map(compileGlob),
    });
  }
  if (!layers.length) throw new Error("boundaries: define at least one layer");
  const names = layers.map((l) => l.name);
  const check = (v, where) =>
    list(v).map((n) => {
      if (n !== "*" && !names.includes(n)) throw new Error(`boundaries: ${where} names unknown layer "${n}". Layers: ${names.join(", ")}`);
      return n;
    });
  const fallback = config.default ?? "deny";
  if (fallback !== "deny" && fallback !== "allow") throw new Error(`boundaries: default must be "allow" or "deny"`);
  const typeImports = config.typeImports ?? "check";
  if (typeImports !== "check" && typeImports !== "ignore") throw new Error(`boundaries: typeImports must be "check" or "ignore"`);
  const rules = (config.rules ?? []).map((r, i) => {
    keys(r, ["from", "allow", "deny", "kind", "message"], `rules[${i}]`);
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
  const project = config.project ?? {};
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
    callees: config.callees ?? ["require"],
    aliases: Object.entries(config.aliases ?? {}).map(splitStar),
    scopes,
    packages: project.packages ?? {},
    files: project.files ? new Set(project.files) : undefined,
    synced: config.project !== undefined,
    layerCache: new Map(),
    pathCache: new Map(),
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
        if (g.test(file)) return { name: layer.name, isolate: layer.isolate, instance: file.split("/").slice(0, g.depth).join("/") };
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
  const out = [];
  const ext = /\.([cm]?jsx?)$/.exec(path);
  if (ext) for (const e of JS_TO_TS[ext[1]]) out.push(path.slice(0, -ext[1].length) + e);
  else if (KNOWN_EXT.test(path)) out.push(path);
  for (const e of EXTS) out.push(`${path}.${e}`);
  for (const e of EXTS) out.push(path ? `${path}/index.${e}` : `index.${e}`);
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
  return best.targets.map((t) => t.replace("*", () => mid));
}

/** Root-relative paths a specifier may point to, or undefined for something outside the project. */
export function targets(c, fromFile, spec) {
  if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
    const p = join(dirname(fromFile), spec);
    return p === undefined ? undefined : [p];
  }
  const inline = matchAlias(c.aliases, spec);
  if (inline) return inline.map((t) => join("", t)).filter((t) => t !== undefined);
  const scope = c.scopes.find((s) => s.dir === "" || fromFile.startsWith(`${s.dir}/`));
  if (scope) {
    const hit = matchAlias(scope.paths, spec);
    if (hit) return hit.map((t) => join("", t)).filter((t) => t !== undefined);
  }
  const parts = spec.split("/");
  const name = spec[0] === "@" ? parts.slice(0, 2).join("/") : parts[0];
  const pkg = Object.hasOwn(c.packages, name) ? c.packages[name] : undefined;
  if (pkg) {
    const sub = spec.slice(name.length + 1);
    const key = sub ? `./${sub}` : ".";
    if (pkg.exports && Object.hasOwn(pkg.exports, key)) return [pkg.exports[key]];
    return sub ? [`${pkg.dir}/${sub}`, `${pkg.dir}/src/${sub}`] : [`${pkg.dir}/src/index`, `${pkg.dir}/index`];
  }
  if (scope?.baseUrl !== undefined) {
    const p = join(scope.baseUrl, spec);
    return p === undefined ? undefined : [p];
  }
  return undefined;
}

/**
 * The layer of an import: at most one entry per place an alias points to. With a file list the answer is one exact
 * file. Without one, "../a" may be a.ts or a/index.ts. If those fall in different layers, the layer listed first in
 * the config wins, as it does for files, so put the specific globs ("**\/*.repo.ts", "features/*\/index.ts") first.
 */
export function resolveLayers(c, fromFile, spec) {
  const bare = spec.replace(/(?!^)[?#].*$/, ""); // "./a.svg?url", but keep "#internal"
  const paths = targets(c, fromFile, bare);
  if (!paths) return [];
  if (c.files) {
    for (const p of paths) {
      for (const file of candidates(p)) {
        if (!c.files.has(file)) continue;
        const layer = layerOf(c, file);
        return layer ? [layer] : [];
      }
    }
  }
  return paths.map((p) => firstLayer(c, p)).filter(Boolean);
}

function firstLayer(c, path) {
  if (!c.pathCache.has(path)) c.pathCache.set(path, find(c, candidates(path), [`${path}.ts`, `${path}/index.ts`]));
  return c.pathCache.get(path);
}

/** Undefined when the import is allowed, otherwise the rule that forbids it. Later rules win. */
export function verdict(c, from, to, kind) {
  const same = from.name === to.name;
  if (same && !(from.isolate && from.instance !== to.instance)) return undefined;
  let allowed = c.fallback === "allow";
  let by;
  const has = (names, n) => names.includes(n) || names.includes("*");
  for (const r of c.rules) {
    if (!has(r.from, from.name) || (r.kind && r.kind !== kind)) continue;
    if (has(r.deny, to.name)) {
      allowed = false;
      by = r;
    } else if (has(r.allow, to.name)) {
      allowed = true;
      by = undefined;
    }
  }
  return allowed ? undefined : { rule: by };
}

/** Message for a forbidden import, or undefined. `file` is relative to the root. */
export function check(c, file, spec, kind) {
  if (kind === "type" && c.typeImports === "ignore") return undefined;
  const from = layerOf(c, file);
  if (!from) return undefined;
  const hits = resolveLayers(c, file, spec);
  if (!hits.length) return undefined;
  let first;
  for (const layer of hits) {
    const v = verdict(c, from, layer, kind);
    if (!v) return undefined; // an alias with several targets: silent if any of them is allowed
    first ??= { v, layer };
  }
  const { v, layer } = first;
  const name = (l) => (l.isolate ? `"${l.name}" (${l.instance})` : `"${l.name}"`);
  const custom = v.rule?.message ?? c.message;
  const what = `Layer ${name(from)} may not import ${kind === "type" ? "types from " : ""}layer ${name(layer)}.`;
  return `${what} Import: "${spec}".${custom ? ` ${custom}` : ""}`;
}

/**
 * A message when an import is plainly an alias but no alias matches, because passing it silently would look like a
 * clean result. "@/x" and "~/x" can never be npm packages. "#x" may point to one, so it only counts before a sync.
 */
export function unseen(c, file, spec) {
  if (!/^[@~]\//.test(spec) && !(spec[0] === "#" && !c.synced)) return undefined;
  if (!layerOf(c, file) || targets(c, file, spec)) return undefined;
  return `Boundaries cannot tell where "${spec}" points. Add it to "aliases" or run "npx biome-boundaries sync".`;
}

/** Root-relative path, or undefined when the file is outside the root. */
export function relativeTo(root, abs) {
  const p = slash(abs);
  return p.startsWith(`${root}/`) ? p.slice(root.length + 1) : undefined;
}
