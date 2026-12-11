import user from "../domain/user";
import { db } from "../infra/db";
import { cart } from "../features/cart";
import { total } from "../features/cart/total"; // !! app -> features
export const run = () => [user, db, cart, total];
