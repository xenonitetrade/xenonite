// Close a position. mode 0: the owner closes (needs the spend key). mode 1: a stop or take-profit
// was hit at `exit` (anyone holding the opening, i.e. the keeper). mode 2: liquidation, equity
// under maintenance margin, everything goes to the house. The payout note always belongs to the
// owner key, so whoever proves this cannot redirect the money.
use nocta_lib::{MM_BPS, note, payout_salt, pos_commit, pos_inner, pubkey, u64_of};

fn main(
    margin: Field, pk: Field, pos_salt: Field, stop: Field, tp: Field, sk: Field,
    commit: pub Field,
    market: pub Field,
    side: pub Field,
    notional: pub Field,
    entry: pub Field,
    exit: pub Field,
    pnl_abs: pub Field,
    pnl_neg: pub Field,
    fee: pub Field,
    mode: pub Field,
    payout_cm: pub Field,
    house_abs: pub Field,
    house_neg: pub Field,
) {
    assert(pos_commit(pos_inner(margin, pk, pos_salt, stop, tp), market, side, notional, entry) == commit, "not this position");
    assert((pnl_neg == 0) | (pnl_neg == 1));
    assert((house_neg == 0) | (house_neg == 1));
    let m = u64_of(margin);
    let p = u64_of(pnl_abs);
    let f = u64_of(fee);
    let x = u64_of(exit);
    let st = u64_of(stop);
    let t = u64_of(tp);
    let gain = if pnl_neg == 0 { m + p } else { m };
    let loss = if pnl_neg == 0 { f } else { f + p };

    let mut v: u64 = 0;
    if mode == 0 {
        assert(pubkey(sk) == pk, "not the owner");
        assert(gain >= loss, "underwater, liquidate instead");
        v = gain - loss;
    } else if mode == 1 {
        let long = side == 0;
        let hit_stop = (st != 0) & (if long { x <= st } else { x >= st });
        let hit_tp = (t != 0) & (if long { x >= t } else { x <= t });
        assert(hit_stop | hit_tp, "no trigger");
        assert(gain >= loss, "underwater, liquidate instead");
        v = gain - loss;
    } else {
        assert(mode == 2);
        let maint = u64_of(notional) * MM_BPS / 10000;
        assert(gain < loss + maint, "healthy");
    }
    assert(note(v as Field, pk, payout_salt(pos_salt)) == payout_cm);
    // the house receives margin - payout (signed)
    if m >= v {
        assert((house_neg == 0) & (u64_of(house_abs) == m - v));
    } else {
        assert((house_neg == 1) & (u64_of(house_abs) == v - m));
    }
}
