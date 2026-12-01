// Secret ballot: prove you are a registered voter with `weight` and vote once per proposal,
// without revealing which registration is yours.
use nocta_lib::{D_VOTE, DEPTH, h3, merkle_root, pubkey, u64_of};

fn main(
    sk: Field, index: Field, path: [Field; DEPTH],
    root: pub Field,
    proposal: pub Field,
    choice: pub Field,
    weight: pub Field,
    nf: pub Field,
) {
    assert((choice == 0) | (choice == 1) | (choice == 2), "against, for or abstain");
    let _ = u64_of(weight);
    let leaf = h3(D_VOTE, pubkey(sk), weight);
    assert(merkle_root(leaf, index, path) == root, "not a voter");
    assert(h3(D_VOTE, sk, proposal) == nf);
}
