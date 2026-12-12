import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const work = path.join(repo, ".work", "tests");
export const NAME = "biome-plugin-boundaries";
export const BIOME = process.env.BIOME_BIN ?? path.join(repo, "node_modules/@biomejs/biome/bin/biome");

/** Copy a fixture next to a real copy of the package, the way an install lays it out. */
export function setup(fixture, name = fixture, git = true) {
  const dir = path.join(work, name);
  rmSync(dir, { recursive: true, force: true });
  cpSync(path.join(repo, "test/fixtures", fixture), dir, { recursive: true });
  const pkg = path.join(dir, "node_modules", NAME);
  mkdirSync(pkg, { recursive: true });
  for (const f of ["package.json", "src", "bin"]) cpSync(path.join(repo, f), path.join(pkg, f), { recursive: true });
  // A repository of its own, as a real project is. Without it git lists no files here, because .work is ignored.
  if (git) execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

export const cli = (dir, ...args) => spawnSync(process.execPath, [path.join(repo, "bin/biome-boundaries.js"), ...args], { cwd: dir, encoding: "utf8" });
export const sync = (dir, ...args) => cli(dir, "sync", ...args);

export function biome(dir, ...args) {
  const [cmd, pre] = BIOME.endsWith(".exe") ? [BIOME, []] : [process.execPath, [BIOME]];
  const r = spawnSync(cmd, [...pre, ...args], { cwd: dir, encoding: "utf8", maxBuffer: 1e8 });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** Every plugin diagnostic as { at: "file:line:col", message }, plus the exit code. */
export function check(dir, ...args) {
  const r = biome(dir, "check", "--max-diagnostics=none", "--reporter=github", ...args);
  const found = [...r.out.matchAll(/^::(\w+) title=plugin,file=(.+?),line=(\d+),endLine=\d+,col=(\d+),endColumn=\d+::(.*)$/gm)].map((m) => ({
    level: m[1],
    file: path.relative(dir, path.resolve(dir, decodeURIComponent(m[2]))).replace(/\\/g, "/"),
    line: +m[3],
    col: +m[4],
    message: m[5],
  }));
  return { ...r, found };
}

export function files(dir, skip = ["node_modules"]) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (skip.includes(e.name) ? [] : files(path.join(dir, e.name), skip)) : [path.join(dir, e.name)]));
}

/** "file:line from -> to" for each `// !! from -> to` marker in the fixture. */
export function expected(dir) {
  return files(dir)
    .flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((l, i) => {
          const m = /\/\/ !! (\w+) -> (\w+)/.exec(l);
          return m ? [`${path.relative(dir, f).replace(/\\/g, "/")}:${i + 1} ${m[1]} -> ${m[2]}`] : [];
        }),
    )
    .sort();
}

export const short = (found) =>
  found
    .map((d) => {
      const m = /^Layer "(\w+)".*? may not import (?:types from )?layer "(\w+)"/.exec(d.message);
      return `${d.file}:${d.line} ${m ? `${m[1]} -> ${m[2]}` : d.message}`;
    })
    .sort();

export { execFileSync, existsSync };
