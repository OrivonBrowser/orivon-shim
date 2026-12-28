// The RFC 6455 framing http.WebSocket reads and writes: a frame as a client encodes it (masked, in each of the three
// length forms), and a parser that must produce the same frames whatever size the chunks it is fed, and refuse
// what a server may not send.

import { describe, expect, it } from 'vitest'
import { FrameParser, MAX_FRAME_PAYLOAD, OPCODE, ProtocolError, encodeFrame, appended, type Frame } from '../websocket-frames.js'
import { frameBytes } from '../../tests/support/websocket-server.js'

/** The frame `encodeFrame` wrote, read back with the rules of a server: unmasked by its own key. */
function decodeClientFrame (bytes: Uint8Array): { fin: boolean, opcode: number, length: number, lengthBytes: number, masked: boolean, payload: Uint8Array, total: number } {
  const length7 = (bytes[1] as number) & 0x7f
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const [length, lengthBytes] = length7 < 126 ? [length7, 0] : length7 === 126 ? [view.getUint16(2), 2] : [Number(view.getBigUint64(2)), 8]
  const keyAt = 2 + lengthBytes
  const masked = ((bytes[1] as number) & 0x80) !== 0
  const payload = new Uint8Array(length)
  for (let i = 0; i < length; i++) payload[i] = (bytes[keyAt + 4 + i] as number) ^ (bytes[keyAt + (i % 4)] as number)
  return { fin: ((bytes[0] as number) & 0x80) !== 0, opcode: (bytes[0] as number) & 0x0f, length, lengthBytes, masked, payload, total: keyAt + 4 + length }
}

function parse (...chunks: Uint8Array[]): Frame[] {
  const frames: Frame[] = []
  const parser = new FrameParser((frame) => frames.push(frame))
  for (const chunk of chunks) parser.push(chunk)
  return frames
}

const patterned = (length: number): Uint8Array => Uint8Array.from({ length }, (_, i) => (i * 7 + 3) & 0xff)

describe('encodeFrame', () => {
  it.each([
    [0, 0], [1, 0], [125, 0], [126, 2], [300, 2], [65535, 2], [65536, 8], [100000, 8]
  ])('a %i byte payload is masked, with the length in the %i extra bytes the protocol gives it', (length, lengthBytes) => {
    const payload = patterned(length)
    const frame = decodeClientFrame(encodeFrame(OPCODE.binary, payload))
    expect(frame).toMatchObject({ fin: true, opcode: OPCODE.binary, length, lengthBytes, masked: true })
    expect(Array.from(frame.payload)).toEqual(Array.from(payload))
    expect(frame.total).toBe(encodeFrame(OPCODE.binary, payload).length)
  })

  it('names the opcode, and leaves the payload it was given untouched', () => {
    const payload = Uint8Array.of(1, 2, 3)
    for (const opcode of [OPCODE.text, OPCODE.close, OPCODE.ping, OPCODE.pong]) expect(decodeClientFrame(encodeFrame(opcode, payload)).opcode).toBe(opcode)
    expect(Array.from(payload)).toEqual([1, 2, 3])
  })

  it('masks each frame with a fresh random key, so the payload is not sent as it is', () => {
    const payload = new Uint8Array(64).fill(0x55)
    const keys = new Set(Array.from({ length: 8 }, () => Array.from(encodeFrame(OPCODE.text, payload).subarray(2, 6)).join(',')))
    expect(keys.size).toBeGreaterThan(1)
    expect(Array.from(encodeFrame(OPCODE.text, payload).subarray(6, 14))).not.toEqual(Array.from(payload.subarray(0, 8)))
  })
})

describe('FrameParser', () => {
  it.each([0, 1, 125, 126, 65535, 65536, 200000])('reads a %i byte frame, whole', (length) => {
    const payload = patterned(length)
    const [frame, ...rest] = parse(frameBytes(OPCODE.binary, payload))
    expect(rest).toEqual([])
    expect(frame).toMatchObject({ fin: true, opcode: OPCODE.binary })
    expect(Array.from(frame?.payload ?? [])).toEqual(Array.from(payload))
  })

  it.each([1, 3, 7])('reads the same frames fed %i byte(s) at a time', (size) => {
    const bytes = Buffer.concat([frameBytes(OPCODE.text, 'hello'), frameBytes(OPCODE.ping, ''), frameBytes(OPCODE.binary, patterned(300)), frameBytes(OPCODE.close, Buffer.from([3, 232]))])
    const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => new Uint8Array(bytes.subarray(i * size, (i + 1) * size)))
    expect(parse(...chunks).map((frame) => [frame.opcode, frame.payload.length])).toEqual([[OPCODE.text, 5], [OPCODE.ping, 0], [OPCODE.binary, 300], [OPCODE.close, 2]])
  })

  it('reads many frames in one chunk, and a frame whose header and payload arrive apart', () => {
    const one = frameBytes(OPCODE.text, 'a')
    const two = frameBytes(OPCODE.text, 'bc')
    expect(parse(Buffer.concat([one, two, one])).map((frame) => frame.payload.length)).toEqual([1, 2, 1])
    expect(parse(two.subarray(0, 2), two.subarray(2)).map((frame) => frame.payload.length)).toEqual([2])
  })

  it('keeps the FIN bit, so a message in parts can be put together', () => {
    const frames = parse(Buffer.concat([frameBytes(OPCODE.text, 'a', { fin: false }), frameBytes(OPCODE.continuation, 'b')]))
    expect(frames.map((frame) => [frame.fin, frame.opcode])).toEqual([[false, OPCODE.text], [true, OPCODE.continuation]])
  })

  it('gives each payload a buffer of exactly its size, which a message may hand on, however its bytes arrived', () => {
    const [frame] = parse(frameBytes(OPCODE.binary, patterned(10)))
    expect(frame?.payload.buffer.byteLength).toBe(10)
    const whole = frameBytes(OPCODE.binary, patterned(300))
    const [split] = parse(whole.subarray(0, 100), whole.subarray(100, 200), whole.subarray(200))
    expect(split?.payload.buffer.byteLength).toBe(300)
    expect(Array.from(split?.payload ?? [])).toEqual(Array.from(patterned(300)))
  })

  it('does not keep the chunk a payload came in: the buffer it hands on is its own', () => {
    const chunk = new Uint8Array(frameBytes(OPCODE.binary, patterned(10)))
    const [frame] = parse(chunk)
    chunk.fill(0)
    expect(Array.from(frame?.payload ?? [])).toEqual(Array.from(patterned(10)))
  })

  const refused: Array<[string, Buffer, 1002 | 1009, RegExp]> = [
    ['a masked frame', frameBytes(OPCODE.text, 'x', { mask: true }), 1002, /cannot be masked/],
    ['reserved bit 1', frameBytes(OPCODE.text, 'x', { rsv: 4 }), 1002, /RSV1/],
    ['reserved bit 2', frameBytes(OPCODE.text, 'x', { rsv: 2 }), 1002, /RSV2/],
    ['reserved bit 3', frameBytes(OPCODE.text, 'x', { rsv: 1 }), 1002, /RSV3/],
    ['a reserved data opcode', frameBytes(3, 'x'), 1002, /opcode/],
    ['a reserved control opcode', frameBytes(11, 'x'), 1002, /opcode/],
    ['a fragmented control frame', frameBytes(OPCODE.ping, 'x', { fin: false }), 1002, /Control frame/],
    ['a control frame of 126 bytes', frameBytes(OPCODE.ping, 'a'.repeat(126)), 1002, /Control frame/],
    ['a payload beyond the limit', Buffer.from([0x82, 127, 0, 0, 0, 0, 0x20, 0, 0, 0]), 1009, /too large/],
    ['a length of 2^63', Buffer.from([0x82, 127, 0x80, 0, 0, 0, 0, 0, 0, 0]), 1009, /too large/]
  ]
  it.each(refused)('refuses %s with %#d', (_name, bytes, code, message) => {
    const parser = new FrameParser(() => {})
    let thrown: unknown
    try { parser.push(bytes) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(ProtocolError)
    expect((thrown as ProtocolError).closeCode).toBe(code)
    expect((thrown as ProtocolError).message).toMatch(message)
  })

  it('refuses a length beyond the limit before it holds a byte of the payload', () => {
    const head = Buffer.alloc(10)
    head[0] = 0x82
    head[1] = 127
    head.writeBigUInt64BE(BigInt(MAX_FRAME_PAYLOAD) + 1n, 2)
    expect(() => new FrameParser(() => {}).push(head)).toThrow(ProtocolError)
  })

  describe('a header that announces a payload larger than what follows', () => {
    const header = (length: number): Buffer => {
      const head = Buffer.alloc(10)
      head[0] = 0x82
      head[1] = 127
      head.writeBigUInt64BE(BigInt(length), 2)
      return head
    }

    it('allocates nothing for it: four headers of 128 MiB leave the memory held by array buffers where it was', () => {
      const before = process.memoryUsage().arrayBuffers
      const parsers = Array.from({ length: 4 }, () => {
        const parser = new FrameParser(() => {})
        parser.push(header(MAX_FRAME_PAYLOAD))
        return parser
      })
      const grown = process.memoryUsage().arrayBuffers - before
      expect(parsers).toHaveLength(4)
      expect(grown).toBeLessThan(1024 * 1024)
    })

    it('holds only the bytes that came, and hands the payload over when the last one has', () => {
      const frames: Frame[] = []
      const parser = new FrameParser((frame) => frames.push(frame))
      const before = process.memoryUsage().arrayBuffers
      parser.push(header(MAX_FRAME_PAYLOAD))
      const piece = new Uint8Array(64 * 1024).fill(7)
      for (let i = 0; i < 16; i++) parser.push(piece)
      const grown = process.memoryUsage().arrayBuffers - before
      expect(frames).toEqual([])
      expect(grown).toBeLessThan(4 * 1024 * 1024)
    })

    it('hands over a payload that came in pieces as one buffer, once it is whole', () => {
      const frames = parse(header(200000), ...Array.from({ length: 4 }, () => patterned(50000)))
      expect(frames.map((frame) => frame.payload.length)).toEqual([200000])
      expect(frames[0]?.payload.buffer.byteLength).toBe(200000)
    })
  })

  it('reads nothing once it has refused a frame', () => {
    const frames: Frame[] = []
    const parser = new FrameParser((frame) => frames.push(frame))
    expect(() => parser.push(frameBytes(3, 'x'))).toThrow(ProtocolError)
    parser.push(frameBytes(OPCODE.text, 'fine'))
    expect(frames).toEqual([])
  })
})

describe('gathering a payload that arrives in tiny pieces', () => {
  it('holds a buffer no more than twice what has arrived, and none for an empty piece', () => {
    let buffer = new Uint8Array(0)
    const buffers = new Set<Uint8Array>()
    for (let filled = 0; filled < 1000; filled++) {
      buffer = appended(buffer, filled, Uint8Array.of(filled & 0xff), 5000)
      buffers.add(buffer)
      expect(buffer.length).toBeLessThanOrEqual(2 * (filled + 1))
    }
    expect(buffers.size).toBeLessThanOrEqual(11)
    expect(appended(buffer, 1000, new Uint8Array(0), 5000)).toBe(buffer)
    expect([...buffer.subarray(0, 3)]).toEqual([0, 1, 2])
  })
})
