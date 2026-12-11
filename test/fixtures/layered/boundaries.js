import { boundaries } from "biome-plugin-boundaries-placeholder";
import project from "./boundaries.project.js";

export const boundary = boundaries({
  project,
  layers: {
    api: "src/features/*/index.ts",
    shared: "src/shared/**",
    infra: ["src/infra/**", "src/**/*.repo.ts"],
    domain: "src/domain/**",
    app: "src/app/**",
    features: { files: "src/features/*/**", isolate: true },
  },
  rules: [
    { from: "*", allow: "shared" },
    { from: "app", allow: ["domain", "infra", "api"] },
    { from: "infra", allow: "domain" },
    { from: "infra", deny: "app", message: "Use a port in domain instead." },
    { from: "domain", allow: "infra", kind: "type" },
    { from: ["features", "api"], allow: ["domain", "api", "features"] },
    { from: "features", deny: "features" },
    { from: "shared", deny: "*" },
  ],
});
