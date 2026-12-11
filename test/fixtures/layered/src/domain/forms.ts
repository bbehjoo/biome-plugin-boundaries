export { db } from "../infra/db"; // !! domain -> infra
export * from "../infra/db"; // !! domain -> infra
export * as ns from "../infra/db"; // !! domain -> infra
export type { Db } from "../infra/db";
export { type Db as Db2 } from "../infra/db";
import "../infra/db"; // !! domain -> infra
import def, { type Db as X } from "../infra/db"; // !! domain -> infra
import eq = require("../infra/db"); // !! domain -> infra
export const lazy = () => import("../infra/db"); // !! domain -> infra
export const tpl = () => import(`../infra/db`); // !! domain -> infra
export const computed = (n: string) => import(`../infra/${n}`);
export const req = require("../infra/db"); // !! domain -> infra
export type T1 = import("../infra/db").Db;
export type T2 = typeof import("../infra/db");
export const notAnImport = [`../infra/db`, "../infra/db", def, eq] as unknown as X;
declare module "../infra/db" {
  interface Extra { a: 1 }
}
