import { ast, defineRule, registerDiagnostic } from "@biomejs/runtime/plugin";
import { check, compile, join, relativeTo, slash, unseen } from "./core.js";

/**
 * Biome gives a plugin no way to ask where it or the project lives. The only trace is the path in an error stack,
 * so the project root is read from the stack frame of the file that called boundaries(). This is a workaround.
 */
function callerDir() {
  let last;
  for (const line of String(new Error("x").stack ?? "").split("\n")) {
    const m = /\((.+?):\d+:\d+\)\s*$/.exec(line);
    if (m && /[\\/]/.test(m[1])) last = slash(m[1]);
  }
  return last?.slice(0, last.lastIndexOf("/"));
}

function findRoot(option) {
  const given = option === undefined ? undefined : slash(option);
  if (given && /^(?:[A-Z]:)?\//.test(given)) return given.replace(/\/$/, "");
  const dir = callerDir();
  if (!dir) throw new Error('boundaries: this Biome version does not reveal the config file path. Set an absolute "root".');
  if (!given) return dir;
  const unix = dir.startsWith("/");
  const p = join(dir, given);
  return unix ? `/${p}` : p;
}

/** The text inside a plain string or template literal, or undefined for anything computed. */
function unquote(s) {
  const q = s?.[0];
  if ((q !== '"' && q !== "'" && q !== "`") || s.at(-1) !== q || (q === "`" && s.includes("${"))) return undefined;
  return s.slice(1, -1);
}

/** True when every named specifier is marked `type`: import { type A, type B } from "x". */
function allInlineTypes(specifiers) {
  const items = [...(specifiers ?? [])];
  return items.length > 0 && items.every((s) => s.typeToken);
}

function kindOf(clause) {
  if (clause.typeToken) return "type";
  if (clause.kind === "JS_IMPORT_NAMED_CLAUSE") return allInlineTypes(clause.namedSpecifiers?.specifiers) ? "type" : "value";
  if (clause.kind === "JS_EXPORT_NAMED_FROM_CLAUSE") return allInlineTypes(clause.specifiers) ? "type" : "value";
  return "value";
}

/** [node to highlight, specifier, "value" | "type"] or undefined. */
function read(node, callees) {
  switch (node.kind) {
    case "JS_MODULE_SOURCE": {
      const parent = node.parent;
      if (!parent || parent.kind === "TS_EXTERNAL_MODULE_DECLARATION") return undefined; // declare module "x" {}
      const clause = parent.kind === "TS_EXTERNAL_MODULE_REFERENCE" ? parent.parent : parent; // import a = require("x")
      return [node, unquote(node.text), kindOf(clause ?? parent)];
    }
    case "TS_IMPORT_TYPE": {
      const arg = node.arguments?.argument;
      return arg && [arg, unquote(arg.text), "type"];
    }
    case "JS_CALL_EXPRESSION":
      if (!callees.includes(node.callee?.text)) return undefined;
    // falls through
    case "JS_IMPORT_CALL_EXPRESSION": {
      const arg = node.arguments?.args?.[0];
      return arg && [arg, unquote(arg.text), "value"];
    }
  }
}

/** Build the Biome rule. Export the result from the file listed in biome.json "plugins". */
export function boundaries(config) {
  const compiled = compile(config);
  const root = findRoot(config.root);
  const kinds = ["JS_MODULE_SOURCE", "JS_IMPORT_CALL_EXPRESSION", "TS_IMPORT_TYPE"];
  if (compiled.callees.length) kinds.push("JS_CALL_EXPRESSION");
  let lastPath; // a file's imports come one after another
  let file;
  return defineRule({
    query: ast(...kinds),
    run(node, ctx) {
      const found = read(node, compiled.callees);
      if (!found || found[1] === undefined) return;
      if (ctx.filePath !== lastPath) {
        lastPath = ctx.filePath;
        file = relativeTo(root, lastPath);
      }
      if (file === undefined) return;
      const message = check(compiled, file, found[1], found[2]);
      if (message) return registerDiagnostic(found[0], compiled.severity, message);
      const gap = unseen(compiled, file, found[1]);
      if (gap) registerDiagnostic(found[0], "warning", gap);
    },
  });
}
