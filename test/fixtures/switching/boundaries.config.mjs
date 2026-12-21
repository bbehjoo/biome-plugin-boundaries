export default {
  layers: {
    shared: "src/shared/**",
    features: { files: "src/features/*/**", isolate: true },
    app: "src/app/**",
  },
  rules: [
    { from: "*", allow: "shared" },
    { from: "app", allow: "features" },
  ],
};
