// biome-ignore lint/plugin/boundary: checked by hand
import { db } from "../infra/db";
// biome-ignore lint/plugin: checked by hand
import { db as b } from "../infra/db";
import { db as c } from "../infra/db"; // !! domain -> infra
export default [db, b, c];
