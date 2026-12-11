export default {
  external: ["@acme/not-here"],
  layers: { apps: "apps/**", ui: "packages/ui/**", data: "packages/data/**", util: "packages/util/**" },
  rules: [
    { from: "apps", allow: ["ui", "data", "util"] },
    { from: ["ui", "data"], allow: "util" },
  ],
};
