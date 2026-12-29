// The program's linear memory, and the preview1 structs the host reads from
// and writes into it (field offsets from wasi_snapshot_preview1.witx).
//
// Every accessor asks for the view of the memory as it is now, which is kept
// until the memory grows. Never hold a view across an `await`: while a program
// is suspended another export may grow its memory, which detaches the old buffer.

export interface Iovec {
  readonly ptr: number
  readonly len: number
}

export const Filetype = {
  UNKNOWN: 0,
  CHARACTER_DEVICE: 2,
  DIRECTORY: 3,
  REGULAR_FILE: 4,
  SYMBOLIC_LINK: 7
} as const

export interface Filestat {
  readonly ino: bigint
  readonly filetype: number
  readonly size: bigint
  /** How many names the file has: one where not given. */
  readonly nlink?: bigint
  readonly mtimNs: bigint
  /** The modification time where not given. */
  readonly atimNs?: bigint
  readonly ctimNs?: bigint
}

export interface Fdstat {
  readonly filetype: number
  readonly flags: number
  readonly rightsBase: bigint
  readonly rightsInheriting: bigint
}

const IOVEC_SIZE = 8
export const DIRENT_SIZE = 24

// A byte order mark that begins a name is part of it.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const utf8Encoder = new TextEncoder()

export class InvalidUtf8 extends Error {}

/**
 * WebAssembly hands an i32 to JavaScript as a signed number, so a pointer
 * or length above 2 GiB arrives negative. Every one is read through this.
 */
export function unsigned (value: number): number {
  return value >>> 0
}

// By name: a buffer another realm made is none of this one's class.
const isShared = (buffer: ArrayBufferLike): boolean => Object.prototype.toString.call(buffer) === '[object SharedArrayBuffer]'

/** A C program handed the host a null pointer, where Linux has nothing mapped. */
export class NullPointer extends RangeError {}

export class GuestMemory {
  #memory: WebAssembly.Memory | undefined
  #view: DataView | undefined
  /** Whether the memory is shared: a view of one stays good when it grows, and only ends too early. */
  #shared = false
  /** A second memory the program sees from the address `#from` up, and nothing below it. */
  #upper: WebAssembly.Memory | undefined
  #from = Infinity

  /** Set for a C program on an emulated Linux, where nothing lives at address 0. A plain WASI program may use it. */
  nullFaults = false

  bind (memory: WebAssembly.Memory): void {
    this.#memory = memory
    this.#view = undefined
    this.#shared = isShared(memory.buffer)
  }

  bindUpper (memory: WebAssembly.Memory, from: number): void {
    this.#upper = memory
    this.#from = from
  }

  /** The second memory, where one was bound. */
  get upper (): WebAssembly.Memory | undefined { return this.#upper }

  get view (): DataView {
    if (this.#memory === undefined) throw new Error('WASI host used before bindMemory(): pass the instance to start() or initialize() first')
    // The memory keeps one buffer until it grows, and a view costs more to make than what is read through it.
    const { buffer } = this.#memory
    if (this.#view?.buffer !== buffer) this.#view = new DataView(buffer)
    return this.#view as DataView
  }

  /**
   * The view and the offset in it for `length` bytes at `ptr`. Past what this thread knows of a shared memory, another
   * thread may have grown it: the engine says so only when it gets to it, and `grow(0)` brings the length up to date.
   */
  #at (ptr: number, length: number): [DataView, number] {
    const start = unsigned(ptr)
    if (this.nullFaults && start === 0 && length > 0) throw new NullPointer('null guest pointer')
    // To ask a memory for its buffer takes longer than the read or the write itself.
    const known = this.#shared && start < this.#from ? this.#view : undefined
    if (known !== undefined && start + length <= known.byteLength) return [known, start]
    const upper = start >= this.#from ? this.#upper : undefined
    const offset = upper === undefined ? start : start - this.#from
    const memory = upper ?? this.#memory
    let view = upper === undefined ? this.view : new DataView(upper.buffer)
    if (offset + length > view.byteLength && isShared(view.buffer)) {
      memory?.grow(0)
      view = new DataView((memory as WebAssembly.Memory).buffer)
      if (upper === undefined) this.#view = view
    }
    return [view, offset]
  }

  /** The bytes from `ptr` to the end of the memory it is in, `most` at the most; none or fewer past the end. */
  room (ptr: number, most: number): number {
    const [view, at] = this.#at(ptr, most)
    return Math.min(view.byteLength - at, most)
  }

  /** Every memory the program sees, whole and as large as it is now. */
  whole (): ArrayBufferLike[] {
    return [this.#memory, this.#upper].flatMap((memory) => {
      if (memory === undefined) return []
      if (isShared(memory.buffer)) memory.grow(0)
      return [memory.buffer]
    })
  }

  /** A fresh window onto guest memory; RangeError when out of bounds, which the host reports as FAULT. */
  bytes (ptr: number, len: number): Uint8Array {
    const length = unsigned(len)
    const [{ buffer }, start] = this.#at(ptr, length)
    if (start + length > buffer.byteLength) throw new RangeError('guest pointer out of bounds')
    return new Uint8Array(buffer, start, length)
  }

  string (ptr: number, len: number): string {
    try {
      // A copy: TextDecoder refuses a view over a shared memory, which a threaded build's is.
      return utf8.decode(this.bytes(ptr, len).slice())
    } catch (error) {
      if (error instanceof RangeError) throw error
      throw new InvalidUtf8('path is not valid UTF-8')
    }
  }

  u8 (ptr: number, value: number): void { const [view, at] = this.#at(ptr, 1); view.setUint8(at, value) }
  u16 (ptr: number, value: number): void { const [view, at] = this.#at(ptr, 2); view.setUint16(at, value, true) }
  u32 (ptr: number, value: number): void { const [view, at] = this.#at(ptr, 4); view.setUint32(at, value, true) }
  u64 (ptr: number, value: bigint): void { const [view, at] = this.#at(ptr, 8); view.setBigUint64(at, value, true) }
  readU32 (ptr: number): number { const [view, at] = this.#at(ptr, 4); return view.getUint32(at, true) }
  readU64 (ptr: number): bigint { const [view, at] = this.#at(ptr, 8); return view.getBigUint64(at, true) }
  readU16 (ptr: number): number { const [view, at] = this.#at(ptr, 2); return view.getUint16(at, true) }
  readU8 (ptr: number): number { const [view, at] = this.#at(ptr, 1); return view.getUint8(at) }

  iovecs (ptr: number, count: number): Iovec[] {
    const [view, start] = this.#at(ptr, unsigned(count) * IOVEC_SIZE)
    const out: Iovec[] = []
    for (let i = 0; i < unsigned(count); i++) {
      const at = start + i * IOVEC_SIZE
      out.push({ ptr: view.getUint32(at, true), len: view.getUint32(at + 4, true) })
    }
    return out
  }

  /** Copies the bytes the iovecs name out of guest memory, so the copy survives an await. */
  gather (iovecs: readonly Iovec[]): Uint8Array {
    const total = iovecs.reduce((sum, iov) => sum + iov.len, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const iov of iovecs) {
      out.set(this.bytes(iov.ptr, iov.len), offset)
      offset += iov.len
    }
    return out
  }

  /** Writes `data` across the iovecs in order; returns how many bytes fit. */
  scatter (iovecs: readonly Iovec[], data: Uint8Array): number {
    let offset = 0
    for (const iov of iovecs) {
      if (offset >= data.length) break
      const chunk = data.subarray(offset, offset + iov.len)
      this.bytes(iov.ptr, chunk.length).set(chunk)
      offset += chunk.length
    }
    return offset
  }

  filestat (ptr: number, stat: Filestat): void {
    this.bytes(ptr, 64).fill(0)
    this.u64(ptr + 8, stat.ino)
    this.u8(ptr + 16, stat.filetype)
    this.u64(ptr + 24, stat.nlink ?? 1n)
    this.u64(ptr + 32, stat.size)
    this.u64(ptr + 40, stat.atimNs ?? stat.mtimNs)
    this.u64(ptr + 48, stat.mtimNs)
    this.u64(ptr + 56, stat.ctimNs ?? stat.mtimNs)
  }

  fdstat (ptr: number, stat: Fdstat): void {
    this.bytes(ptr, 24).fill(0)
    this.u8(ptr, stat.filetype)
    this.u16(ptr + 2, stat.flags)
    this.u64(ptr + 8, stat.rightsBase)
    this.u64(ptr + 16, stat.rightsInheriting)
  }
}

export function encodeUtf8 (text: string): Uint8Array {
  return utf8Encoder.encode(text)
}

/** One `dirent` header followed by its name, as fd_readdir packs them. */
export function encodeDirent (next: bigint, ino: bigint, name: Uint8Array, filetype: number): Uint8Array {
  const out = new Uint8Array(DIRENT_SIZE + name.length)
  const view = new DataView(out.buffer)
  view.setBigUint64(0, next, true)
  view.setBigUint64(8, ino, true)
  view.setUint32(16, name.length, true)
  view.setUint8(20, filetype)
  out.set(name, DIRENT_SIZE)
  return out
}
