// Settle an expired option: the payout (public, from the oracle) becomes a note for the owner.
// Anyone holding the opening can prove it (normally the keeper); the money can only go to pk.
use nocta_lib::{D_OPT, h2, D_PAY, note, owner_tag, u64_of};

fn main(
    pk: Field, opt_salt: Field,
    tag: pub Field,
    payout: pub Field,
    payout_cm: pub Field,
) {
    assert(owner_tag(D_OPT, pk, opt_salt) == tag, "not this option");
    let _ = u64_of(payout);
    assert(note(payout, pk, h2(D_PAY, opt_salt)) == payout_cm);
}
