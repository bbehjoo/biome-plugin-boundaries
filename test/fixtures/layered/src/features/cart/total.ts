import { pay } from "../pay";
import { secret } from "../pay/secret"; // !! features -> features
import { local } from "./local";
export const total = () => [pay, secret, local];
