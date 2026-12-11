import { run } from "../app/main"; // !! shared -> app
export const log = (m: unknown) => [m, run];
