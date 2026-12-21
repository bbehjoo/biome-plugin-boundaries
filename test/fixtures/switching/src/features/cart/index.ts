import { button } from "../../shared/ui/button";
import { pay } from "../pay";
import { total } from "./total";
import type { Main } from "../../app/main";
export const cart: unknown = [button, pay, total] as Main[];
