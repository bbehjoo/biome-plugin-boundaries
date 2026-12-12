import { ast, defineRule, registerDiagnostic } from "@biomejs/runtime/plugin";
import { check, compile, listed, relativeTo, slash, unseen } from "./core.js";
import { findRoot } from "./root.js";

/**
 * Biome gives a plugin no way to ask where it or the project lives. The only trace is the path in an error stack,
 * so the folder of the generated file, which is the outermost frame, is read from there. This is a workaround.
 */
function callerDir() {
  let last;
  for (const line of String(new Error("x").stack ?? "").split("\n")) {
    const m = /\((.+?):\d+:\d+\)\s*$/.exec(line);
    if (m && /[\\/]/.test(m[1])) last = slash(m[1]);
  }
  return last?.slice(0, last.lastIndexOf("/"));
}

/** The text inside a plain string or template literal, or undefined for anything computed. */
function unquote(s) {
  const q = s?.[0];
  if ((q !== '"' && q !== "'" && q !== "`") || s.length < 2 || s.at(-1) !== q || (q === "`" && s.includes("${"))) return undefined;
  const inner = s.slice(1, -1);
  // "a" + name + "b" starts and ends with a quote too. A second quote that is not escaped gives it away.
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\") i++;
    else if (inner[i] === q) return undefined;
  }
  return inner;
}

/** The text without parentheses around it: import(("./x")). */
function bare(text) {
  let t = String(text ?? "").trim();
  while (t[0] === "(" && t.at(-1) === ")") t = t.slice(1, -1).trim();
  return t;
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

/**
 * Biome fills these fields in even for half-typed code. One that is missing means a Biome release renamed it, and
 * every import of that form would pass unchecked, so stop instead.
 */
function need(value, field) {
  if (value === undefined || value === null) throw new Error(`boundaries: this Biome version has no "${field}" where imports are read, so nothing can be checked. Please report this.`);
  return value;
}

/** [node to highlight, specifier, "value" | "type", "import" | "require"] or undefined. */
function read(node, callees) {
  switch (node.kind) {
    case "JS_MODULE_SOURCE": {
      const parent = need(node.parent, "parent");
      if (parent.kind === "TS_EXTERNAL_MODULE_DECLARATION") return undefined; // declare module "x" {}
      const clause = parent.kind === "TS_EXTERNAL_MODULE_REFERENCE" ? parent.parent : parent; // import a = require("x")
      return [node, unquote(need(node.text, "text")), kindOf(clause ?? parent), parent.kind === "TS_EXTERNAL_MODULE_REFERENCE" ? "require" : "import"];
    }
    case "TS_IMPORT_TYPE": {
      // Not need(): a half-typed "type T = import" has no arguments yet.
      const arg = node.arguments?.argument;
      return arg && [arg, unquote(bare(arg.text)), "type", "import"];
    }
    case "JS_CALL_EXPRESSION":
    case "JS_IMPORT_CALL_EXPRESSION": {
      // Without spaces, so that a call broken over two lines still counts.
      if (node.kind === "JS_CALL_EXPRESSION" && !callees.includes(String(need(node.callee, "callee").text).replace(/\s+/g, ""))) return undefined;
      const arg = need(need(node.arguments, "arguments").args, "args")[0];
      // require() and calls like jest.mock() resolve as require does.
      return arg && [arg, unquote(bare(arg.text)), "value", node.kind === "JS_CALL_EXPRESSION" ? "require" : "import"];
    }
  }
}

/** Build the Biome rule. Called by the file that "biome-boundaries sync" writes. */
export function boundaries(config, project) {
  const compiled = compile(config, project);
  const root = findRoot(callerDir(), config.root);
  compiled.anyCase = root[1] === ":";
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
        if (file !== undefined && root[1] === ":") file = listed(compiled, file);
      }
      if (file === undefined) return;
      const message = check(compiled, file, found[1], found[2], found[3]);
      if (message) return registerDiagnostic(found[0], compiled.severity, message);
      const gap = unseen(compiled, file, found[1], found[2], found[3]);
      if (gap) registerDiagnostic(found[0], compiled.severity, gap);
    },
  });
}
