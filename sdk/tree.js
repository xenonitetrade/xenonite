// Mirror of the pool's incremental Merkle tree (depth 20, Poseidon2, zero leaf = 0).
import { DEPTH, h2 } from "./field.js";

export const ZEROS = (() => { const z = [0n]; for (let i = 1; i <= DEPTH; i++) z.push(h2(z[i - 1], z[i - 1])); return z; })();

export class Tree {
  constructor() { this.levels = Array.from({ length: DEPTH + 1 }, () => []); }
  get size() { return this.levels[0].length; }
  insert(leaf) {
    let i = this.levels[0].length, node = BigInt(leaf);
    this.levels[0].push(node);
    for (let d = 0; d < DEPTH; d++) {
      const sib = i % 2 ? this.levels[d][i - 1] : ZEROS[d];
      node = i % 2 ? h2(sib, node) : h2(node, sib);
      i >>= 1;
      this.levels[d + 1][i] = node;
    }
    return this.levels[0].length - 1;
  }
  root() { return this.size ? this.levels[DEPTH][0] : ZEROS[DEPTH]; }
  indexOf(leaf) { return this.levels[0].indexOf(BigInt(leaf)); }
  path(index) {
    const out = [];
    for (let d = 0, i = index; d < DEPTH; d++, i >>= 1) {
      const s = i ^ 1;
      out.push(this.levels[d][s] ?? ZEROS[d]);
    }
    return out;
  }
}
