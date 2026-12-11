import { boundaries } from "biome-plugin-boundaries-placeholder";
import project from "./boundaries.project.js";

export const boundary = boundaries({
  project,
  layers: { apps: "apps/**", ui: "packages/ui/**", data: "packages/data/**", util: "packages/util/**" },
  rules: [
    { from: "apps", allow: ["ui", "data", "util"] },
    { from: ["ui", "data"], allow: "util" },
  ],
});
