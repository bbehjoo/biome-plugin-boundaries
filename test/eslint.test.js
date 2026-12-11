// The same two fixtures through eslint-plugin-boundaries, with an equivalent config written for it.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import boundaries from "eslint-plugin-boundaries";
import { scan } from "../src/scan.js";
import { check, setup, sync } from "./helpers.js";

// Version 7 matches single files ("features/*/index.ts") by category, so every layer is a category here and only
// "features" is also an element, which is what keeps one feature apart from another.
const layer = (category, pattern) => ({ category, pattern });
const any = (names) => names.map((categories) => ({ file: { categories } }));
const allow = (from, to, dependency) => ({ from: any(from), allow: { to: any(to), ...(dependency && { dependency }) } });
const deny = (from, to) => ({ from: any(from), disallow: { to: any(to) } });
const ALL = ["api", "shared", "domain", "app", "infra", "features"];

const CONFIGS = {
  layered: {
    files: [
      layer("api", "src/features/*/index.ts"),
      layer("shared", "src/shared/**"),
      layer("infra", ["src/infra/**", "src/**/*.repo.ts"]),
      layer("domain", "src/domain/**"),
      layer("app", "src/app/**"),
      layer("features", "src/features/*/**"),
    ],
    elements: [{ type: "feature", pattern: "src/features/*", partialMatch: false }],
    policies: [
      allow(ALL, ["shared"]),
      allow(["app"], ["domain", "infra", "api"]),
      allow(["infra"], ["domain"]),
      allow(["domain"], ["infra"], { kind: ["type", "typeof"] }),
      allow(["features", "api"], ["domain", "api", "features"]),
      deny(["features"], ["features"]),
      deny(["shared"], ALL),
      ...["shared", "infra", "domain", "app"].map((l) => allow([l], [l])),
    ],
  },
  monorepo: {
    files: [layer("apps", "apps/**"), layer("ui", "packages/ui/**"), layer("data", "packages/data/**"), layer("util", "packages/util/**")],
    elements: [],
    policies: [allow(["apps"], ["ui", "data", "util"]), allow(["ui", "data"], ["util"]), ...["apps", "ui", "data", "util"].map((l) => allow([l], [l]))],
  },
};

async function eslint(dir, { files, elements, policies }) {
  const linter = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    errorOnUnmatchedPattern: false,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx,cjs}"],
        languageOptions: { parser },
        plugins: { boundaries },
        settings: {
          "boundaries/elements": elements,
          "boundaries/files": files,
          "boundaries/files-single-match": true,
          "boundaries/root-path": dir,
          "boundaries/legacy-warnings": false,
          "import/resolver": { typescript: { project: ["tsconfig.json", "apps/*/tsconfig.json", "packages/*/tsconfig.json"].map((p) => path.join(dir, p)) } },
        },
        rules: { "boundaries/dependencies": ["error", { default: "disallow", policies }] },
      },
    ],
  });
  const results = await linter.lintFiles(["src", "apps", "packages"].map((d) => `${d}/**/*.{ts,tsx,cjs}`));
  return results
    .flatMap((r) => r.messages.filter((m) => m.ruleId === "boundaries/dependencies").map((m) => `${path.relative(dir, r.filePath).replace(/\\/g, "/")}:${m.line}`))
    .sort();
}

const DIFFERENCES = {
  layered: {
    onlyBiome: [
      "src/app/Page.vue:2", // ESLint was given no Vue parser
      "src/domain/broken.ts:1", // syntax error further down: ESLint stops, Biome recovers
    ],
    onlyEslint: [
      "src/domain/forms.ts:5", // export { type Db } from: ESLint calls it a value import, we call it type-only
      "src/domain/suppressed-file.ts:2", // biome-ignore comments mean nothing to ESLint
      "src/domain/suppressed-file.ts:3",
      "src/domain/suppressed.ts:2",
      "src/domain/suppressed.ts:4",
      "src/domain/user.ts:10", // import { type Db } from: as above
    ],
  },
  monorepo: {
    onlyBiome: [
      "packages/ui/src/button.ts:2", // "@acme/data/client" does not resolve, but the package it names is known
      "packages/util/src/index.ts:1", // "@acme/ui" resolves to dist/, which is not built
    ],
    onlyEslint: [],
  },
};

for (const fixture of ["layered", "monorepo"]) {
  test(`${fixture}: same violations as eslint-plugin-boundaries, apart from the listed ones`, async () => {
    const dir = setup(fixture, `eslint-${fixture}`);
    for (const [name, { dir: at }] of Object.entries(scan(dir).packages)) {
      const link = path.join(dir, "node_modules", name);
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(path.join(dir, at), link, "junction");
    }
    sync(dir);
    const ours = [...new Set(check(dir).found.map((d) => `${d.file}:${d.line}`))].sort();
    const theirs = [...new Set(await eslint(dir, CONFIGS[fixture]))];
    console.log(`${fixture}: Biome ${ours.length}, ESLint ${theirs.length}, both ${ours.filter((x) => theirs.includes(x)).length}`);
    assert.deepEqual({ onlyBiome: ours.filter((x) => !theirs.includes(x)), onlyEslint: theirs.filter((x) => !ours.includes(x)) }, DIFFERENCES[fixture]);
  });
}
