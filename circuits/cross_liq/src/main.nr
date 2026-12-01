// Liquidate a cross account: equity (collateral + unrealized - close fees) is under maintenance.
// The keeper proves it from the encrypted opening; the seized collateral goes to the house.
use nocta_lib::{acc_inner, bit, ge_signed, u64_of};

fn main(
    collateral: Field, pk: Field, salt: Field,
    inner: pub Field,
    unreal_abs: pub Field,
    unreal_neg: pub Field,
    fees: pub Field,
    maint: pub Field,
    seized: pub Field,
) {
    bit(unreal_neg);
    assert(acc_inner(collateral, pk, salt) == inner, "not this account");
    assert(collateral == seized);
    let c = u64_of(collateral);
    // healthy would be: c + unreal >= fees + maint
    assert(!ge_signed(c, u64_of(unreal_abs), unreal_neg, u64_of(fees) + u64_of(maint)), "healthy");
}
