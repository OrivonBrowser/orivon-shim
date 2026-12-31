// What is in a folder the site ships, told to a thread that asks about its names one after another, so that it answers the next by
// itself. A program that loads a hundred modules looks at a thousand names, most of which are not there, and each look is a call to the
// kernel's thread. What was told is good while a count that both share stands still: the kernel raises it before anything it does or
// hears of may make a name, take one away or change what `stat` says of one.

/** The count, one for all kernels and programs of a realm. */
export class NamesTurn {
  readonly #words: Int32Array

  constructor (readonly buffer: ArrayBufferLike = typeof SharedArrayBuffer === 'undefined' ? new ArrayBuffer(4) : new SharedArrayBuffer(4)) {
    this.#words = new Int32Array(buffer)
  }

  get now (): number { return Atomics.load(this.#words, 0) }
  /** Whatever was told of names is old. */
  over (): void { Atomics.add(this.#words, 0, 1) }
}

/** The bytes of `struct statx` that hold anything; the rest are 0. */
export const STAT_BYTES = 144
export const STATX_BYTES = 256

/** One name; without `stat` where the kernel has to say what is there. */
export interface NameKnown { readonly name: string, readonly stat?: Uint8Array | undefined }

/**
 * A path whose names are the same to every system the site's files may lie on, which is most: the rest are asked about, and so is one with a name longer
 * than Linux takes. Names that may be another's by their case are asked about too (`KnownNames.look`).
 */
export const PLAIN_PATH = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.@+-]{1,255}(?=\/|$))+$/
const PLAIN_NAME = /^[\w.@+-]+$/

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const HEAD_BYTES = 12

/** `folder`'s names, seen `age` ms ago, as one message, or undefined where they take more than `most` bytes or one of them is not plain. */
export function namesMessage (turn: number, folder: string, names: readonly NameKnown[], most: number, age = 0): Uint8Array | undefined {
  if (names.some(({ name }) => !PLAIN_NAME.test(name))) return undefined
  const text = encoder.encode([folder.replaceAll('/', '\0'), ...names.map(({ name, stat }) => `${stat === undefined ? '?' : '='}${name}`)].join('/'))
  const stats = names.flatMap(({ stat }) => stat === undefined ? [] : [stat])
  const length = HEAD_BYTES + text.length + stats.length * STAT_BYTES
  if (length > most) return undefined
  const message = new Uint8Array(length)
  const view = new DataView(message.buffer)
  view.setInt32(0, turn)
  view.setInt32(4, text.length)
  view.setInt32(8, Math.ceil(age))
  message.set(text, HEAD_BYTES)
  stats.forEach((stat, at) => { message.set(stat, HEAD_BYTES + text.length + at * STAT_BYTES) })
  return message
}

interface Folder { readonly at: number, readonly names: ReadonlyMap<string, Uint8Array | undefined>, readonly folded: ReadonlySet<string> }

/**
 * How long what the kernel saw is good for a thread, in ms, the time it lay in the kernel counted: as long as the kernel keeps what it has seen
 * (kernel/vfs/seen.ts), since a person's file manager tells nobody of a change.
 */
export const LIFE_MS = 500
/** What a thread keeps of all it was told. */
const MOST_BYTES = 1 << 20

/** The thread's side. */
export class KnownNames {
  readonly #folders = new Map<string, Folder>()
  /** What the count was at when they were told: a message from another count makes all of them old. */
  #told = 0
  #bytes = 0

  constructor (readonly turn: NamesTurn) {}

  /** Takes in what `namesMessage` made. */
  told (message: Uint8Array): void {
    const view = new DataView(message.buffer, message.byteOffset, message.length)
    const end = HEAD_BYTES + view.getInt32(4)
    const [folder, ...entries] = decoder.decode(message.subarray(HEAD_BYTES, end)).split('/') as [string, ...string[]]
    const names = new Map<string, Uint8Array | undefined>()
    let stat = end
    for (const entry of entries) {
      names.set(entry.slice(1), entry.startsWith('=') ? message.subarray(stat, stat += STAT_BYTES) : undefined)
    }
    const turn = view.getInt32(0)
    if (turn !== this.#told || this.#bytes + message.length > MOST_BYTES) this.#forget()
    this.#told = turn
    this.#bytes += message.length
    this.#folders.set(folder.replaceAll('\0', '/'), { at: performance.now() - view.getInt32(8), names, folded: new Set([...names.keys()].map((name) => name.toLowerCase())) })
  }

  #forget (): void {
    this.#folders.clear()
    this.#bytes = 0
  }

  /** What is at `path`: null for nothing, undefined where the kernel has to say. */
  look (path: string): Uint8Array | null | undefined {
    const found = this.#find(path)
    return found === undefined || found === null ? found : found.stat
  }

  /** Whether anything is at `path`, which is then no link: the names of a folder that holds one are not told. Undefined where the kernel has to say. */
  has (path: string): boolean | undefined {
    const found = this.#find(path)
    return found === undefined ? undefined : found !== null
  }

  #find (path: string): { readonly stat: Uint8Array | undefined } | null | undefined {
    if (this.#folders.size === 0) return undefined
    if (this.#told !== this.turn.now) { this.#forget(); return undefined }
    if (!PLAIN_PATH.test(path)) return undefined
    const slash = path.lastIndexOf('/')
    const above = path.slice(0, slash)
    const folder = this.#folders.get(above)
    if (folder === undefined) return undefined
    if (performance.now() - folder.at >= LIFE_MS) return undefined
    const name = path.slice(slash + 1)
    if (folder.names.has(name)) return { stat: folder.names.get(name) }
    return folder.folded.has(name.toLowerCase()) ? undefined : null
  }
}
