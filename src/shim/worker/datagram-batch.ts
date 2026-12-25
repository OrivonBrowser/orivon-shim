// Several datagrams as one message between a page and its Worker, which transfers the one buffer they are packed in: a
// message costs far more than the bytes in it. A record is a head of HEAD bytes (big-endian) and the datagram's own:
//   2 length, 2 port, 1 TTL (0: none named), 1 the address, by its place in `peers`.

import type { Datagram } from '../../contracts/handles.js'

/** `ttl` is optional in `orivon.net`; a contracts copy without it still carries it here. */
export type Carried = Datagram & { readonly ttl?: number }

export interface Batch {
  readonly data: Uint8Array<ArrayBuffer>
  readonly peers: readonly string[]
}

const HEAD = 6
const MOST_BYTES = 65_535
const MOST_PEERS = 256

/** Whether the format can say it; what it cannot crosses as it is, for the browser to judge. */
export function fits (datagram: Carried): boolean {
  const { data, address, port, ttl } = datagram
  return data instanceof Uint8Array && data.byteLength <= MOST_BYTES && typeof address === 'string' &&
    Number.isInteger(port) && port >= 0 && port <= 65_535 && (ttl === undefined || (Number.isInteger(ttl) && ttl > 0 && ttl <= 255))
}

/** Packs datagrams as they come; the bytes are copied by `add`, so their buffer is its owner's again at once. */
export class Packer {
  #buffer = new Uint8Array(64 * 1024)
  #used = 0
  #peers: string[] = []
  count = 0

  /** `datagram` has to fit. False when it has to wait for the next batch. */
  add ({ data, address, port, ttl }: Carried): boolean {
    let peer = this.#peers.indexOf(address)
    if (peer === -1 && this.#peers.length === MOST_PEERS) return false
    const end = this.#used + HEAD + data.byteLength
    if (end > this.#buffer.length) {
      const larger = new Uint8Array(Math.max(end, this.#buffer.length * 2))
      larger.set(this.#buffer.subarray(0, this.#used))
      this.#buffer = larger
    }
    if (peer === -1) peer = this.#peers.push(address) - 1
    const at = this.#used
    const out = this.#buffer
    out[at] = data.byteLength >> 8
    out[at + 1] = data.byteLength & 255
    out[at + 2] = port >> 8
    out[at + 3] = port & 255
    out[at + 4] = ttl ?? 0
    out[at + 5] = peer
    out.set(data, at + HEAD)
    this.#used = end
    this.count++
    return true
  }

  /** What was packed since the last `take`, in a buffer of its own. */
  take (): Batch {
    const batch = { data: this.#buffer.slice(0, this.#used), peers: this.#peers }
    this.#used = 0
    this.#peers = []
    this.count = 0
    return batch
  }
}

/** Each datagram of a batch in order; `data` is a view of the batch's buffer. */
export function eachDatagram ({ data, peers }: Batch, each: (datagram: Carried) => void): void {
  for (let at = 0; at < data.length;) {
    const start = at + HEAD
    const end = start + (data[at]! << 8 | data[at + 1]!)
    const address = peers[data[at + 5]!]!
    const ttl = data[at + 4]!
    each({ data: data.subarray(start, end), address, port: data[at + 2]! << 8 | data[at + 3]!, family: address.includes(':') ? 'IPv6' : 'IPv4', ...(ttl === 0 ? {} : { ttl }) })
    at = end
  }
}
