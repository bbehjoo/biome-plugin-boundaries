import { query } from "@acme/data"; // !! ui -> data
import { query as q2 } from "@acme/data/client"; // !! ui -> data
import { query as q3 } from "@lib/data"; // !! ui -> data
import { query as q4 } from "../../data/src/index"; // !! ui -> data
import { fmt } from "@acme/util";
import main from "@acme/web/src/main"; // !! ui -> apps
import { x } from "@acme/not-here";
export const Button = [query, q2, q3, q4, fmt, main, x];
