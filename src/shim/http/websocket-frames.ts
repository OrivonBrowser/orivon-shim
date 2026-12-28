// RFC 6455 framing for the client side of http.WebSocket: encoding a masked frame, and a parser that turns the bytes a
// server sends into frames. It knows nothing of messages, close codes or the handshake; websocket.ts reads the frames.

export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const

/** The payload a single control frame may carry (RFC 6455 section 5.5). */
export const MAX_CONTROL_PAYLOAD = 125

/**
 * The largest frame, and the largest message in parts, this client takes: one past it fails the connection with 1009. It
 * bounds the page's memory, since a message is held whole and, while its parts are joined, twice. Node's WebSocket has
 * no bound this low (it delivers a message of 129 MiB), so the limit is this package's own.
 */
export const MAX_FRAME_PAYLOAD = 128 * 1024 * 1024

export interface Frame {
  readonly fin: boolean
  readonly opcode: number
  /** Backed by an ArrayBuffer of exactly its size, so a message may hand the buffer on. */
  readonly payload: Uint8Array<ArrayBuffer>
}

/** A server's violation of the protocol: the close code the client answers with, and why. */
export class ProtocolError extends Error {
  readonly closeCode: 1002 | 1007 | 1009

  constructor (closeCode: 1002 | 1007 | 1009, message: string) {
    super(message)
    this.name = 'ProtocolError'
    this.closeCode = closeCode
  }
}

const isControl = (opcode: number): boolean => opcode >= 0x8
const isKnown = (opcode: number): boolean => opcode <= 0x2 || (opcode >= 0x8 && opcode <= 0xa)

/** One frame as a client sends it: FIN set, the payload masked with a fresh random key (section 5.3). */
export function encodeFrame (opcode: number, payload: Uint8Array): Uint8Array {
  const length = payload.length
  const extended = length < 126 ? 0 : length < 0x10000 ? 2 : 8
  const out = new Uint8Array(2 + extended + 4 + length)
  out[0] = 0x80 | opcode
  if (extended === 0) {
    out[1] = 0x80 | length
  } else if (extended === 2) {
    out[1] = 0x80 | 126
    out[2] = length >>> 8
    out[3] = length & 0xff
  } else {
    out[1] = 0x80 | 127
    const view = new DataView(out.buffer)
    view.setUint32(2, Math.floor(length / 0x100000000))
    view.setUint32(6, length >>> 0)
  }
  const keyAt = 2 + extended
  const key = globalThis.crypto.getRandomValues(new Uint8Array(4))
  out.set(key, keyAt)
  const bodyAt = keyAt + 4
  for (let i = 0; i < length; i++) out[bodyAt + i] = (payload[i] as number) ^ (key[i & 3] as number)
  return out
}

const NOTHING = new Uint8Array(0)

/**
 * `into` with a copy of `piece` at `filled`: the same buffer, or one at least twice its size and never past `limit`. A
 * copy owns its bytes, so what a chunk came from is not kept alive by it.
 */
export function appended (into: Uint8Array<ArrayBuffer>, filled: number, piece: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
  let buffer = into
  if (filled + piece.length > buffer.length) {
    buffer = new Uint8Array(Math.min(limit, Math.max(buffer.length * 2, filled + piece.length)))
    buffer.set(into.subarray(0, filled))
  }
  buffer.set(piece, filled)
  return buffer
}

/**
 * Reads frames off a byte stream, whatever size the chunks are. A frame is handed over once its payload is whole;
 * `push` throws a ProtocolError for what a server may not send (a masked frame, a reserved bit or opcode, a fragmented
 * or oversized control frame, a payload past the limit) and the parser is then finished. A header only names the length:
 * the payload is gathered in a buffer that grows with what arrives, so a header that announces more than the server then
 * sends costs nothing, and a payload sent in tiny chunks holds no more than one sent whole.
 */
export class FrameParser {
  private readonly head = new Uint8Array(10)
  private headLength = 0
  private headNeeded = 2
  private fin = false
  private opcode = 0
  /** True from the header that named a payload until its last byte. */
  private inPayload = false
  private length = 0
  private payload = NOTHING
  private filled = 0
  private failed = false

  constructor (private readonly onFrame: (frame: Frame) => void) {}

  push (chunk: Uint8Array): void {
    if (this.failed) return
    try {
      this.read(chunk)
    } catch (error) {
      this.failed = true
      this.payload = NOTHING
      throw error
    }
  }

  private read (chunk: Uint8Array): void {
    let at = 0
    while (at < chunk.length) {
      if (!this.inPayload) {
        while (this.headLength < this.headNeeded && at < chunk.length) this.head[this.headLength++] = chunk[at++] as number
        if (this.headLength < this.headNeeded) return
        if (this.headNeeded === 2) {
          if (this.readFirstTwo()) continue
        } else {
          this.startPayload(this.extendedLength())
        }
        if (!this.inPayload) continue
      }
      const take = Math.min(this.length - this.filled, chunk.length - at)
      this.payload = appended(this.payload, this.filled, chunk.subarray(at, at + take), this.length)
      this.filled += take
      at += take
      if (this.filled === this.length) this.finishFrame()
    }
  }

  /** The two bytes every frame starts with; true when they name a payload length that needs more header bytes. */
  private readFirstTwo (): boolean {
    const [b0, b1] = [this.head[0] as number, this.head[1] as number]
    this.fin = (b0 & 0x80) !== 0
    this.opcode = b0 & 0x0f
    for (const [bit, name] of [[0x40, 'RSV1'], [0x20, 'RSV2'], [0x10, 'RSV3']] as const) {
      if ((b0 & bit) !== 0) throw new ProtocolError(1002, `Expected ${name} to be clear.`)
    }
    if ((b1 & 0x80) !== 0) throw new ProtocolError(1002, 'Frame cannot be masked')
    if (!isKnown(this.opcode)) throw new ProtocolError(1002, 'Invalid opcode received')
    const length = b1 & 0x7f
    if (length === 126) { this.headNeeded = 4; return true }
    if (length === 127) { this.headNeeded = 10; return true }
    this.startPayload(length)
    return false
  }

  private extendedLength (): number {
    const view = new DataView(this.head.buffer)
    if (this.headNeeded === 4) return view.getUint16(2)
    const high = view.getUint32(2)
    // A length of 2^53 or more is beyond any payload this parser holds.
    return high >= 0x200000 ? Number.POSITIVE_INFINITY : high * 0x100000000 + view.getUint32(6)
  }

  private startPayload (length: number): void {
    if (isControl(this.opcode) && (length > MAX_CONTROL_PAYLOAD || !this.fin)) {
      throw new ProtocolError(1002, 'Control frame either too large or fragmented')
    }
    if (length > MAX_FRAME_PAYLOAD) throw new ProtocolError(1009, 'Received payload is too large.')
    this.length = length
    this.filled = 0
    this.payload = NOTHING
    this.inPayload = length > 0
    if (length === 0) this.finishFrame()
  }

  /** The payload is whole, in a buffer of exactly its size, and the parser is ready for the next header. */
  private finishFrame (): void {
    const frame: Frame = { fin: this.fin, opcode: this.opcode, payload: this.payload }
    this.payload = NOTHING
    this.inPayload = false
    this.headLength = 0
    this.headNeeded = 2
    this.onFrame(frame)
  }
}
