// Make a keeper key (run this ON the server; the private part never leaves it):
//   node scripts/keeper-key.mjs            -> new KEEPER_KEY + its public point for KEEPER_PUB
//   node scripts/keeper-key.mjs 0x<key>    -> the public point of an existing key
import { mul, ORDER } from "../sdk/grumpkin.js";
import { randField } from "../sdk/field.js";

const sk = process.argv[2] ? BigInt(process.argv[2]) : randField() % ORDER;
const K = mul(sk);
if (!process.argv[2]) console.log(`KEEPER_KEY=0x${sk.toString(16)}   (keep this in the server env only)`);
console.log(`KEEPER_PUB=${K.x},${K.y}`);
