import { log } from "../shared/log";
import { total } from "@/features/cart/total"; // !! app -> features
export const W = () => <b>{String(log(total))}</b>;
