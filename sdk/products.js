// Input builders for cross margin, options, credit, ballot and Edge Cards. Pure, like client.js.
import {
  DEPTH, hex, randField, pubkey, note, nullifier, payoutSalt, accInner, ownerTag, closedLeaf, posCommit, posInner,
  D_OPT, D_LOAN, D_PAY, D_CARD, h2, h3, mod,
} from "./field.js";
import { encrypt, ORDER } from "./grumpkin.js";

const filler = () => ({ amount: 0n, salt: randField(), index: 0, filler: true });
const zeroPath = () => Array(DEPTH).fill(hex(0));
const rScalar = () => { let r; do { r = randField() % ORDER; } while (r === 0n); return r; };

function locate(tree, pk, n) {
  if (n.filler) return { ...n, index: 0, path: zeroPath() };
  const at = tree.indexOf(note(n.amount, pk, n.salt));
  if (at < 0) throw new Error("note not found in tree");
  return { ...n, index: at, path: tree.path(at).map(hex) };
}
function two(sk, pk, notes, tree) {
  const ins = (notes.length === 2 ? notes : [notes[0] ?? filler(), filler()]).map((n) => locate(tree, pk, n));
  const cms = ins.map((n) => note(n.amount, pk, n.salt));
  return {
    total: ins.reduce((s, n) => s + BigInt(n.amount), 0n),
    nf: cms.map((cm) => nullifier(sk, cm)),
    w: { in_amount: ins.map((n) => hex(n.amount)), in_salt: ins.map((n) => hex(n.salt)), in_index: ins.map((n) => hex(n.index)), in_path: ins.map((n) => n.path) },
  };
}

// ---------------- cross margin ----------------
/**
 * acc: null for a new account, else { collateral, salt }.
 * note: optional { amount, salt } to top up from; deposit: how much of it goes in.
 * delta/unreal: { abs, neg } and req, exactly as the Cross contract will compute them for this update.
 */
export function buildCross({ sk, tree, acc, note: n, deposit = 0n, withdraw = 0n, delta, unreal, req, keeper, oldInner = 0n }) {
  const pk = pubkey(sk);
  const inN = locate(tree, pk, n ?? filler());
  const cm = note(inN.amount, pk, inN.salt), nf = nullifier(sk, cm);
  deposit = BigInt(deposit); withdraw = BigInt(withdraw);
  if (BigInt(inN.amount) < deposit) throw new Error("note too small for this top-up");
  const old = acc ? BigInt(acc.collateral) : 0n;
  let c = old + deposit;
  c = delta.neg ? c - delta.abs : c + delta.abs;
  if (c < 0n) throw new Error("fees exceed collateral");
  if (c < withdraw) throw new Error("withdraw larger than collateral");
  c -= withdraw;
  const healthy = unreal.neg ? c >= BigInt(req) + unreal.abs : c + unreal.abs >= BigInt(req);
  if (!healthy) throw new Error("this would put the account under 10% margin");
  const change = { amount: BigInt(inN.amount) - deposit, salt: randField() };
  const newSalt = randField(), paySalt = randField(), r = rScalar();
  const newInner = accInner(c, pk, newSalt);
  const changeCm = note(change.amount, pk, change.salt), payoutCm = note(withdraw, pk, paySalt);
  const { R, ct } = encrypt(r, keeper, [c, pk, newSalt]);
  const inputs = {
    sk: hex(sk), old_collateral: hex(old), old_salt: hex(acc ? acc.salt : 0n),
    in_amount: hex(inN.amount), in_salt: hex(inN.salt), in_index: hex(inN.index), in_path: inN.path,
    change_salt: hex(change.salt), new_salt: hex(newSalt), payout_salt: hex(paySalt), r: hex(r),
    root: hex(tree.root()), nf: hex(nf), old_inner: hex(oldInner), new_inner: hex(newInner), deposit: hex(deposit),
    change_cm: hex(changeCm), withdraw: hex(withdraw), payout_cm: hex(payoutCm),
    delta_abs: hex(delta.abs), delta_neg: hex(delta.neg ? 1 : 0), unreal_abs: hex(unreal.abs), unreal_neg: hex(unreal.neg ? 1 : 0), req: hex(req),
    keeper: [hex(keeper.x), hex(keeper.y)], enc_r: [hex(R.x), hex(R.y)], ct: ct.map(hex),
  };
  const args = { root: tree.root(), nf, newInner, deposit, changeCm, withdraw, payoutCm, encR: [R.x, R.y], ct };
  return { inputs, args, account: { collateral: c, salt: newSalt }, change, payout: { amount: withdraw, salt: paySalt }, spent: n && !n.filler ? [n] : [] };
}

export function buildCrossLiq({ acc, pk, inner, unreal, fees, maint }) {
  return {
    inputs: { collateral: hex(acc.collateral), pk: hex(pk), salt: hex(acc.salt), inner: hex(inner), unreal_abs: hex(unreal.abs), unreal_neg: hex(unreal.neg ? 1 : 0), fees: hex(fees), maint: hex(maint), seized: hex(acc.collateral) },
    seized: BigInt(acc.collateral),
  };
}

// ---------------- options ----------------
export function buildOptionBuy({ sk, notes, tree, premium, terms, keeper }) {
  const pk = pubkey(sk);
  const { total, nf, w } = two(sk, pk, notes, tree);
  premium = BigInt(premium);
  if (total < premium) throw new Error("not enough in these notes for the premium");
  const change = { amount: total - premium, salt: randField() };
  const optSalt = randField(), tag = ownerTag(D_OPT, pk, optSalt), r = rScalar();
  const { R, ct } = encrypt(r, keeper, [pk, optSalt]);
  const changeCm = note(change.amount, pk, change.salt);
  const inputs = {
    sk: hex(sk), ...w, change_salt: hex(change.salt), opt_salt: hex(optSalt), r: hex(r),
    root: hex(tree.root()), nf: nf.map(hex), change_cm: hex(changeCm), premium: hex(premium), tag: hex(tag), terms: hex(terms),
    keeper: [hex(keeper.x), hex(keeper.y)], enc_r: [hex(R.x), hex(R.y)], ct: ct.map(hex),
  };
  return { inputs, args: { root: tree.root(), nf, changeCm, tag, encR: [R.x, R.y], ct }, change, option: { pk, optSalt, tag }, spent: notes };
}

export function buildOptionSettle({ pk, optSalt, tag, payout }) {
  const salt = h2(D_PAY, optSalt), payoutCm = note(BigInt(payout), pk, salt);
  return { inputs: { pk: hex(pk), opt_salt: hex(optSalt), tag: hex(tag), payout: hex(payout), payout_cm: hex(payoutCm) }, payoutCm, payout: { amount: BigInt(payout), salt } };
}

// ---------------- credit ----------------
export function newLoan(sk) {
  const pk = pubkey(sk), loanSalt = randField(), noteSalt = randField();
  return { loanSalt, tag: ownerTag(D_LOAN, pk, loanSalt), noteSalt, inner: h2(pk, noteSalt) };
}

export function buildRepay({ sk, notes, tree, owed, loanSalt, tag, recipient }) {
  const pk = pubkey(sk);
  const { total, nf, w } = two(sk, pk, notes, tree);
  owed = BigInt(owed);
  if (total < owed) throw new Error("not enough in these notes to repay");
  const change = { amount: total - owed, salt: randField() };
  const changeCm = note(change.amount, pk, change.salt);
  const inputs = {
    sk: hex(sk), ...w, change_salt: hex(change.salt), loan_salt: hex(loanSalt),
    root: hex(tree.root()), nf: nf.map(hex), change_cm: hex(changeCm), owed: hex(owed), tag: hex(tag), recipient: hex(BigInt(recipient)),
  };
  return { inputs, args: { root: tree.root(), nf, changeCm, amount: owed, recipient }, change, spent: notes };
}

// ---------------- ballot ----------------
export function buildVote({ sk, voters, weight, proposal, choice }) {
  const pk = pubkey(sk);
  const idx = voters.indexOf(h3(7n, pk, BigInt(weight)));
  if (idx < 0) throw new Error("not registered in this season");
  const nf = h3(7n, sk, BigInt(proposal));
  return {
    inputs: { sk: hex(sk), index: hex(idx), path: voters.path(idx).map(hex), root: hex(voters.root()), proposal: hex(proposal), choice: hex(choice), weight: hex(weight), nf: hex(nf) },
    nf,
  };
}

// ---------------- edge card ----------------
/** closedTree: Tree of closed leaves; positions: up to 4 of { margin, posSalt, stop, tp, market, side, notional, entry, pnlAbs, pnlNeg } */
export function buildStanding({ sk, closedTree, positions, season, recipient }) {
  if (!positions.length || positions.length > 4) throw new Error("pick 1 to 4 closed positions");
  const pk = pubkey(sk), K = 4;
  const slot = (i) => positions[i];
  let gain = 0n, loss = 0n;
  const f = (k, fn, dflt = 0n) => Array.from({ length: K }, (_, i) => hex(slot(i) ? fn(slot(i)) : dflt));
  const idx = [], paths = [], nf = [], fillers = [];
  for (let i = 0; i < K; i++) {
    const p = slot(i);
    if (!p) { const fl = randField(); fillers.push(fl); idx.push(0); paths.push(zeroPath()); nf.push(h3(D_CARD, fl, BigInt(season))); continue; }
    fillers.push(0n);
    const commit = posCommit(posInner(p.margin, pk, p.posSalt, p.stop, p.tp), BigInt(p.market), BigInt(p.side), BigInt(p.notional), BigInt(p.entry));
    const leaf = closedLeaf(commit, BigInt(p.pnlAbs), p.pnlNeg);
    const at = closedTree.indexOf(leaf);
    if (at < 0) throw new Error("closed position not found in the record");
    idx.push(at); paths.push(closedTree.path(at).map(hex));
    nf.push(h3(D_CARD, h3(sk, BigInt(season), 0n), commit));
    if (p.pnlNeg) loss += BigInt(p.pnlAbs); else gain += BigInt(p.pnlAbs);
  }
  const totalNeg = loss > gain, totalAbs = totalNeg ? loss - gain : gain - loss;
  const inputs = {
    sk: hex(sk), used: Array.from({ length: K }, (_, i) => !!slot(i)),
    margin: f(K, (p) => p.margin), pos_salt: f(K, (p) => p.posSalt), stop: f(K, (p) => p.stop), tp: f(K, (p) => p.tp),
    market: f(K, (p) => BigInt(p.market)), side: f(K, (p) => BigInt(p.side)), notional: f(K, (p) => p.notional), entry: f(K, (p) => p.entry),
    pnl_abs: f(K, (p) => p.pnlAbs), pnl_neg: f(K, (p) => (p.pnlNeg ? 1n : 0n)),
    index: idx.map(hex), path: paths, filler: fillers.map(hex),
    root: hex(closedTree.root()), season: hex(season), recipient: hex(BigInt(recipient)),
    total_abs: hex(totalAbs), total_neg: hex(totalNeg ? 1 : 0), count: hex(positions.length), nf: nf.map(hex),
  };
  return { inputs, args: { root: closedTree.root(), recipient, totalAbs, totalNeg, count: positions.length, nf } };
}
