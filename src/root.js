import { join } from "./core.js";

/** Absolute project folder. `up` is the config's "root", relative to the generated file. */
export function findRoot(dir, up = ".") {
  if (!dir) throw new Error("boundaries: this Biome version does not reveal where the plugin is, so nothing can be checked. Please report this.");
  const root = join(dir, up);
  if (root === undefined) throw new Error(`boundaries: root "${up}" leads above the drive`);
  return root;
}
