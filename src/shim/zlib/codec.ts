// One zlib stream as Node's binding holds it: the library's `z_stream` and the calls on it. Two libraries answer it,
// zlib compiled to WebAssembly (wasm-codec.ts) and pako (pako-codec.ts), so the binding above them (handle.ts) is one.
// A codec's methods answer zlib's own status codes; `msg` is the stream's message, kept until the library changes it.

export interface Codec {
  deflateInit2 (level: number, windowBits: number, memLevel: number, strategy: number): number
  inflateInit2 (windowBits: number): number
  /** `deflateSetDictionary` or `inflateSetDictionary`, by what the stream was made as. */
  setDictionary (dictionary: Uint8Array): number
  /** `deflateReset` or `inflateReset`. */
  reset (): number
  deflateParams (level: number, strategy: number): number
  /** `deflateEnd` or `inflateEnd`, and whatever memory the codec holds for the stream. */
  end (): void

  /** The input and output of one write. `resumed` says this is the rest of the input the last write was given. */
  setBuffers (input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number, resumed: boolean): void
  /** `deflate` or `inflate` once, with what is left of the buffers. */
  process (flush: number): number
  /** Copies what was written to the output given to `setBuffers`; called once, after the last `process` of a write. */
  commit (): void
  readonly availIn: number
  readonly availOut: number
  /** The next unread input byte, or undefined when there is none. */
  nextByte (): number | undefined
  readonly msg: string | null
}
