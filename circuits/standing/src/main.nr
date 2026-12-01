// Edge Card: prove the combined PnL of up to four of your closed positions without saying which.
// Each counted position publishes a per-season nullifier, so it can back only one card a season.
use nocta_lib::{D_CARD, DEPTH, bit, closed_leaf, h3, merkle_root, pos_commit, pos_inner, pubkey, u64_of};

global K: u32 = 4;

fn main(
    sk: Field,
    used: [bool; K],
    margin: [Field; K], pos_salt: [Field; K], stop: [Field; K], tp: [Field; K],
    market: [Field; K], side: [Field; K], notional: [Field; K], entry: [Field; K],
    pnl_abs: [Field; K], pnl_neg: [Field; K],
    index: [Field; K], path: [[Field; DEPTH]; K],
    filler: [Field; K],
    root: pub Field,
    season: pub Field,
    recipient: pub Field,
    total_abs: pub Field,
    total_neg: pub Field,
    count: pub Field,
    nf: pub [Field; K],
) {
    bit(total_neg);
    let pk = pubkey(sk);
    let mut gain: u64 = 0;
    let mut loss: u64 = 0;
    let mut n: u64 = 0;
    for i in 0..K {
        if used[i] {
            bit(pnl_neg[i]);
            let commit = pos_commit(pos_inner(margin[i], pk, pos_salt[i], stop[i], tp[i]), market[i], side[i], notional[i], entry[i]);
            assert(merkle_root(closed_leaf(commit, pnl_abs[i], pnl_neg[i]), index[i], path[i]) == root, "not a closed position");
            assert(h3(D_CARD, h3(sk, season, 0), commit) == nf[i]);
            let p = u64_of(pnl_abs[i]);
            if pnl_neg[i] == 0 { gain += p; } else { loss += p; }
            n += 1;
        } else {
            // unused slots publish a random-looking nullifier so the count is the only tell
            assert(h3(D_CARD, filler[i], season) == nf[i]);
        }
    }
    assert(u64_of(count) == n);
    assert(n > 0, "no positions");
    if gain >= loss { assert((total_neg == 0) & (u64_of(total_abs) == gain - loss)); }
    else { assert((total_neg == 1) & (u64_of(total_abs) == loss - gain)); }
    let _ = recipient;
}
