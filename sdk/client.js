// Builds circuit inputs + contract arguments. Pure: no network, no proving.
import { DEPTH, hex, randField, pubkey, note, nullifier, posInner, payoutSalt, feeOf, pnlOf, MAX_LEV, MIN_MARGIN } from "./field.js";
import { encrypt, ORDER } from "./grumpkin.js";

const filler = () => ({ amount: 0n, salt: randField(), index: 0, filler: true });

function inputsOf(sk, pk, notes, tree) {
  if (notes.length < 1 || notes.length > 2) throw new Error("1 or 2 notes");
  const ins = notes.length === 2 ? notes : [notes[0], filler()];
  if (ins[0].amount === ins[1].amount && ins[0].salt === ins[1].salt) throw new Error("same note twice");
  const cms = ins.map((n) => note(n.amount, pk, n.salt));
  ins.forEach((n, i) => {
    if (n.filler) return;
    const at = tree.indexOf(cms[i]);
    if (at < 0) throw new Error("note not found in tree");
    n.index = at;
  });
  return {
    total: ins.reduce((s, n) => s + BigInt(n.amount), 0n),
    nf: cms.map((cm) => nullifier(sk, cm)),
    w: {
      in_amount: ins.map((n) => hex(n.amount)),
      in_salt: ins.map((n) => hex(n.salt)),
      in_index: ins.map((n) => hex(n.filler ? 0 : n.index)),
      in_path: ins.map((n) => (n.filler ? Array(DEPTH).fill(hex(0)) : tree.path(n.index).map(hex))),
    },
  };
}

export function buildWithdraw({ sk, notes, tree, recipient, amount, relayFee = 0n }) {
  const pk = pubkey(sk);
  const { total, nf, w } = inputsOf(sk, pk, notes, tree);
  amount = BigInt(amount); relayFee = BigInt(relayFee);
  if (total < amount + relayFee) throw new Error("not enough in these notes");
  const change = { amount: total - amount - relayFee, salt: randField() };
  const changeCm = note(change.amount, pk, change.salt);
  const root = tree.root();
  const inputs = {
    sk: hex(sk), ...w, change_salt: hex(change.salt),
    root: hex(root), nf: nf.map(hex), recipient: hex(BigInt(recipient)), amount: hex(amount), relay_fee: hex(relayFee), change_cm: hex(changeCm),
  };
  return { inputs, args: [root, nf, recipient, amount, relayFee, changeCm], change, spent: notes };
}

export function buildOpen({ sk, notes, tree, market, side, notional, margin, limit, stop = 0n, tp = 0n, keeper }) {
  const pk = pubkey(sk);
  const { total, nf, w } = inputsOf(sk, pk, notes, tree);
  notional = BigInt(notional); margin = BigInt(margin);
  const fee = feeOf(notional);
  if (margin < MIN_MARGIN) throw new Error("margin below minimum");
  if (notional < margin || notional > margin * MAX_LEV) throw new Error("leverage must be 1x to 10x");
  if (total < margin + fee) throw new Error("not enough in these notes");
  const change = { amount: total - margin - fee, salt: randField() };
  const changeCm = note(change.amount, pk, change.salt);
  const posSalt = randField();
  const inner = posInner(margin, pk, posSalt, BigInt(stop), BigInt(tp));
  let r; do { r = randField() % ORDER; } while (r === 0n);
  const { R, ct } = encrypt(r, keeper, [margin, pk, posSalt, BigInt(stop), BigInt(tp)]);
  const root = tree.root();
  const inputs = {
    sk: hex(sk), ...w, change_salt: hex(change.salt),
    margin: hex(margin), pos_salt: hex(posSalt), stop: hex(stop), tp: hex(tp), r: hex(r),
    root: hex(root), nf: nf.map(hex), change_cm: hex(changeCm), market: hex(market), side: hex(side),
    notional: hex(notional), limit: hex(limit), fee: hex(fee), inner: hex(inner),
    keeper: [hex(keeper.x), hex(keeper.y)], enc_r: [hex(R.x), hex(R.y)], ct: ct.map(hex),
  };
  const args = { root, nf, changeCm, market: BigInt(market), side: BigInt(side), notional, limit: BigInt(limit), fee, inner, encR: [R.x, R.y], ct };
  const position = { margin, pk, posSalt, stop: BigInt(stop), tp: BigInt(tp), market: Number(market), side: Number(side), notional };
  return { inputs, args, change, position, spent: notes };
}

// pos = { margin, pk, posSalt, stop, tp, market, side, notional, entry, commit }
export function buildClose({ pos, mode, exit, sk = 0n }) {
  const side = Number(pos.side), notional = BigInt(pos.notional), entry = BigInt(pos.entry), margin = BigInt(pos.margin);
  exit = BigInt(exit);
  const fee = feeOf(notional);
  const { abs, neg } = pnlOf(side, notional, entry, exit);
  const gain = neg ? margin : margin + abs, loss = neg ? fee + abs : fee;
  let v = 0n;
  if (mode !== 2) {
    if (gain < loss) throw new Error("position is under water, it can only be liquidated");
    v = gain - loss;
  }
  const pay = { amount: v, salt: payoutSalt(pos.posSalt) };
  const payoutCm = note(v, pos.pk, pay.salt);
  const houseNeg = v > margin, houseAbs = houseNeg ? v - margin : margin - v;
  const inputs = {
    margin: hex(margin), pk: hex(pos.pk), pos_salt: hex(pos.posSalt), stop: hex(pos.stop), tp: hex(pos.tp), sk: hex(sk),
    commit: hex(pos.commit), market: hex(pos.market), side: hex(side), notional: hex(notional), entry: hex(entry), exit: hex(exit),
    pnl_abs: hex(abs), pnl_neg: hex(neg ? 1 : 0), fee: hex(fee), mode: hex(mode), payout_cm: hex(payoutCm),
    house_abs: hex(houseAbs), house_neg: hex(houseNeg ? 1 : 0),
  };
  return { inputs, args: [mode, exit, payoutCm, houseAbs, houseNeg], payout: pay, pnl: { abs, neg }, fee };
}
