import { log } from "../shared/log";
import { log as l2 } from "../shared";
import { db } from "../infra/db"; // !! domain -> infra
import { db as d2 } from "../infra/db.js"; // !! domain -> infra
import { db as d3 } from "../infra"; // !! domain -> infra
import { db as d4 } from "@/infra/db"; // !! domain -> infra
import { db as d5 } from "~infra"; // !! domain -> infra
import { db as d6 } from "#infra/db"; // !! domain -> infra
import type { Db } from "../infra/db";
import { type Db as D2 } from "../infra/db";
import { type Db as D3, db as d7 } from "../infra/db"; // !! domain -> infra
import { load } from "./load.repo"; // !! domain -> infra
import { readFileSync } from "node:fs";
import chalk from "chalk";
import nope from "./does-not-exist";
import gone from "../../../../../../../../../../../../../../../outside/x";
import legacy from "../legacy/old";
import logo from "./logo.svg?url";
export type User = { id: string; db: Db; d2: D2; d3: D3 };
export default [log, l2, db, d2, d3, d4, d5, d6, d7, load, readFileSync, chalk, nope, gone, legacy, logo];
