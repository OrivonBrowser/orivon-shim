// SM3, the hash of the Chinese standard GB/T 32905-2016 (ISO/IEC 10118-3), which Node's `createHash('sm3')` answers and
// `@noble/hashes` has no function for. It is a Merkle-Damgard hash of 64-byte blocks and a 256-bit state, so it sits on
// `@noble/hashes`' own `HashMD` base class: padding, buffering, `clone` and the `CHash` shape that HMAC, HKDF and PBKDF2
// of `@noble/hashes` take come from there, and only the compression function below is written out. The tests hold it to
// the two examples of the standard and to Node's own answer on every input length around a block.

import { HashMD } from '@noble/hashes/_md.js'
import { createHasher } from '@noble/hashes/utils.js'

/** The initial value of the chaining state (GB/T 32905-2016, 4.1). */
const IV = Int32Array.from([0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e])

const rotl = (word: number, shift: number): number => (word << shift) | (word >>> (32 - shift))

/** `T_j <<< (j mod 32)` of every round (5.3.2): the constant is 0x79cc4519 for the first 16 rounds and 0x7a879d8a for the rest. */
const ROUND_CONSTANTS = Int32Array.from({ length: 64 }, (_, round) => rotl(round < 16 ? 0x79cc4519 : 0x7a879d8a, round % 32))

/** The message words of the block being compressed: the 16 read from it, then the 52 the expansion makes (5.3.2). */
const W = new Int32Array(68)

class SM3 extends HashMD<SM3> {
  private readonly state = new Int32Array(8)

  constructor () {
    super(64, 32, 8, false)
    this.state.set(IV)
  }

  protected get (): number[] {
    return Array.from(this.state)
  }

  _cloneInto (to?: SM3): SM3 {
    to ??= new SM3()
    to.state.set(this.state)
    return this._cloneIntoMeta(to)
  }

  protected process (view: DataView, offset: number): void {
    for (let i = 0; i < 16; i++, offset += 4) W[i] = view.getInt32(offset, false)
    for (let i = 16; i < 68; i++) {
      // P1 of the first three terms, then the other two (5.3.2).
      const x = (W[i - 16] as number) ^ (W[i - 9] as number) ^ rotl(W[i - 3] as number, 15)
      W[i] = x ^ rotl(x, 15) ^ rotl(x, 23) ^ rotl(W[i - 13] as number, 7) ^ (W[i - 6] as number)
    }
    const [a0, b0, c0, d0, e0, f0, g0, h0] = this.state as unknown as [number, number, number, number, number, number, number, number]
    let a = a0
    let b = b0
    let c = c0
    let d = d0
    let e = e0
    let f = f0
    let g = g0
    let h = h0
    for (let round = 0; round < 64; round++) {
      const a12 = rotl(a, 12)
      const ss1 = rotl((a12 + e + (ROUND_CONSTANTS[round] as number)) | 0, 7)
      const ss2 = ss1 ^ a12
      // FF and GG are the exclusive or of their three words for 16 rounds, then the majority and the choice (4.3).
      const ff = round < 16 ? a ^ b ^ c : (a & b) | (a & c) | (b & c)
      const gg = round < 16 ? e ^ f ^ g : (e & f) | (~e & g)
      const tt1 = (ff + d + ss2 + ((W[round] as number) ^ (W[round + 4] as number))) | 0
      const tt2 = (gg + h + ss1 + (W[round] as number)) | 0
      d = c
      c = rotl(b, 9)
      b = a
      a = tt1
      h = g
      g = rotl(f, 19)
      f = e
      e = tt2 ^ rotl(tt2, 9) ^ rotl(tt2, 17)
    }
    const { state } = this
    state[0] = a ^ a0
    state[1] = b ^ b0
    state[2] = c ^ c0
    state[3] = d ^ d0
    state[4] = e ^ e0
    state[5] = f ^ f0
    state[6] = g ^ g0
    state[7] = h ^ h0
  }

  protected roundClean (): void {
    W.fill(0)
  }

  destroy (): void {
    this.destroyed = true
    this.buffer.fill(0)
    this.state.fill(0)
  }
}

/** SM3 as `@noble/hashes` shapes a hash: callable on bytes, with `create`, `outputLen` and `blockLen`. */
export const sm3 = createHasher(() => new SM3())
