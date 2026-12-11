import type { User } from "../domain/user";
import { run } from "../app/main"; // !! infra -> app
export type Db = { users: User[] };
export const db = { run };
export default db;
