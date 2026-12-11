// Not part of `npm test`: the language server starts a Biome daemon, which this script stops again at the end.
// node test/lsp.manual.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { biome, BIOME, setup } from "./helpers.js";

const dir = setup("tiny", "lsp");
const config = (rules) => `import { boundaries } from "biome-plugin-boundaries-placeholder";
export const boundary = boundaries({ layers: { domain: "src/domain/**", infra: "src/infra/**" }, rules: [${rules}] });\n`;
writeFileSync(path.join(dir, "boundaries.js"), config(""));
// The real executable, not its Node wrapper: killing the wrapper would leave the executable running.
const exe = BIOME.endsWith(".exe") ? BIOME : createRequire(BIOME).resolve(`@biomejs/cli-${process.platform}-${process.arch}/biome${process.platform === "win32" ? ".exe" : ""}`);
const child = spawn(exe, ["lsp-proxy"], { cwd: dir, stdio: ["pipe", "pipe", "inherit"] });

let buf = Buffer.alloc(0);
let id = 0;
const pending = new Map();
const published = [];
const send = (m) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...m });
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const request = (method, params) => new Promise((ok) => (pending.set(++id, ok), send({ id, method, params })));
child.stdout.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const end = buf.indexOf("\r\n\r\n");
    if (end < 0) return;
    const len = +/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())[1];
    if (buf.length < end + 4 + len) return;
    const m = JSON.parse(buf.subarray(end + 4, end + 4 + len));
    buf = buf.subarray(end + 4 + len);
    if (m.method && m.id !== undefined) send({ id: m.id, result: m.method === "workspace/configuration" ? [{}] : null });
    else if (m.method === "textDocument/publishDiagnostics") published.push(m.params);
    else if (pending.has(m.id)) pending.get(m.id)(m.result ?? m.error);
  }
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const latest = async (uri, ms = 2000) => {
  published.length = 0;
  await wait(ms);
  const last = published.filter((p) => decodeURIComponent(p.uri).toLowerCase() === decodeURIComponent(uri).toLowerCase()).at(-1);
  return last?.diagnostics.map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} ${d.message}`);
};

try {
  const rootUri = pathToFileURL(dir).href;
  await request("initialize", { processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "t" }], capabilities: { workspace: { configuration: true, didChangeWatchedFiles: { dynamicRegistration: true } }, textDocument: { publishDiagnostics: {} } } });
  send({ method: "initialized", params: {} });
  await wait(1000);
  const file = path.join(dir, "src/domain/a.ts");
  const uri = pathToFileURL(file).href;
  let text = readFileSync(file, "utf8");
  send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "typescript", version: 1, text } } });
  const opened = await latest(uri);
  console.log("on open:", opened);
  assert.deepEqual(opened, ['1:20 Layer "domain" may not import layer "infra". Import: "../infra/db".']);

  text = `import type { Db } from "../infra/db";\n${text}`;
  send({ method: "textDocument/didChange", params: { textDocument: { uri, version: 2 }, contentChanges: [{ text }] } });
  const changed = await latest(uri);
  console.log("unsaved edit:", changed);
  assert.equal(changed.length, 2);

  writeFileSync(path.join(dir, "boundaries.js"), config(`{ from: "domain", allow: "infra" }`));
  send({ method: "workspace/didChangeWatchedFiles", params: { changes: [{ uri: pathToFileURL(path.join(dir, "boundaries.js")).href, type: 2 }] } });
  await wait(1500);
  send({ method: "textDocument/didChange", params: { textDocument: { uri, version: 3 }, contentChanges: [{ text: `${text}\n` }] } });
  console.log("after allowing it in boundaries.js:", await latest(uri));

  writeFileSync(path.join(dir, "biome.json"), `${readFileSync(path.join(dir, "biome.json"), "utf8")}\n`);
  send({ method: "workspace/didChangeWatchedFiles", params: { changes: [{ uri: pathToFileURL(path.join(dir, "biome.json")).href, type: 2 }] } });
  await wait(1500);
  send({ method: "textDocument/didChange", params: { textDocument: { uri, version: 4 }, contentChanges: [{ text }] } });
  console.log("after also touching biome.json:", await latest(uri));
  await request("shutdown");
  send({ method: "exit" });
} finally {
  child.kill();
  await new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once("exit", r)));
  console.log(`proxy ${child.pid} ended`);
  console.log(biome(dir, "stop").out.trim());
}
