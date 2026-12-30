// Every name the site ships below its files' folder, in one block of shared memory: with it a thread answers `stat`, `access` and the open of
// what is not there by itself, for a project of thirty thousand files as for one of ten. What the site ships never changes, so a file of it is
// answered for whenever it is asked about. That something is not there holds only while the app itself has nothing there: the kernel stamps the
// folders it knows that of, and a stamp is good while nothing changed in a shipped folder, nothing came from outside the family, and for as long
// as the kernel believes what it has seen (kernel/vfs/seen.ts). One stamp at the top is good for all the folders below it that the app has not.

/** The bytes a name may have to be here: others are not the same to every system the site's files may lie on (names-known.ts). */
const PLAIN = new Uint8Array(256)
for (const char of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.@+-') PLAIN[char.charCodeAt(0)] = 1
const SLASH = 0x2f
const DOT = 0x2e
const MOST_NAME = 255
/** The longest path looked for, in bytes. */
export const MOST_PATH = 1024

const HEADER = { TURN: 0, ERA: 1, OFF: 2, COUNT: 3, READY: 4, WORDS: 8 } as const
/** An entry's words. Its text is the path from the app's files on; INO is worked out by whoever first asks. */
const ENTRY = { HASH: 0, TEXT: 1, LENGTH: 2, PARENT: 3, FLAGS: 4, BLOCK: 5, FROM: 6, SIZE: 7, MODE: 8, INO_LOW: 9, INO_HIGH: 10, STAMP: 11, AT: 12, ERA: 13, WORDS: 14 } as const
export const FLAG = {
  FILE: 1,
  FOLDER: 2,
  /** The kernel has to say what is there. */
  ASK: 4,
  /** The app has something of its own at this shipped folder. */
  OWN: 8,
  /** There are names in this folder that may not be here: the kernel has to say what is not there. */
  MORE: 16
} as const
/** What a stamp says of a folder, in its two lowest bits: the app has no such folder, or all it has there is listed here. */
const KIND = { LACKED: 1, LISTED: 2 } as const
/** Names of the app's own that find room here. */
const SPARE = 4096
const SPARE_BYTES = SPARE * 64
/** How long a stamp is good, in ms, the time what it says was already known counted (kernel/vfs/seen.ts). */
export const STAMP_MS = 500
const CLOCK = 0x3fffffff
const now = (): number => Date.now() & CLOCK
const STAMPS = 0x1fffffff

export const NOTHING = -1
export const UNKNOWN = -2

const encoder = new TextEncoder()
const low = (byte: number): number => byte >= 0x41 && byte <= 0x5a ? byte | 0x20 : byte
const step = (hash: number, byte: number): number => Math.imul(hash ^ low(byte), 0x01000193)
const BASIS = 0x811c9dc5 | 0

export interface ShippedFile { readonly path: string, readonly size: number, readonly mode: number, readonly block: number, readonly from: number, readonly ask: boolean }

/** The block's words and how its entries are found: what the kernel's side and a thread's share. */
class Names {
  readonly words: Int32Array
  readonly text: Uint8Array
  protected readonly mask: number
  protected readonly slotsAt: number
  protected readonly entriesAt: number

  constructor (readonly buffer: ArrayBufferLike, slots: number, entries: number) {
    this.mask = slots - 1
    this.slotsAt = HEADER.WORDS
    this.entriesAt = this.slotsAt + slots
    const words = this.entriesAt + entries * ENTRY.WORDS
    this.words = new Int32Array(buffer, 0, words)
    this.text = new Uint8Array(buffer, words * 4)
  }

  at (entry: number): number { return this.entriesAt + entry * ENTRY.WORDS }

  /** The entry whose path is `length` bytes of `bytes` from `begins` on: UNKNOWN where only the case of a letter differs, which some disks take for one name. */
  find (hash: number, bytes: Uint8Array, begins: number, length: number): number {
    const { words, text } = this
    let folded = NOTHING
    for (let slot = hash & this.mask; ; slot = (slot + 1) & this.mask) {
      const entry = Atomics.load(words, this.slotsAt + slot) - 1
      if (entry < 0) return folded
      const at = this.at(entry)
      if (words[at + ENTRY.HASH] !== hash || words[at + ENTRY.LENGTH] !== length) continue
      const from = words[at + ENTRY.TEXT] as number
      let same = true
      let whole = true
      for (let i = 0; i < length && same; i++) {
        const [one, other] = [text[from + i] as number, bytes[begins + i] as number]
        if (one === other) continue
        whole = false
        same = low(one) === low(other)
      }
      if (same && whole) return entry
      if (same) folded = UNKNOWN
    }
  }
}

/** The kernel's side. */
export class ShippedNames extends Names {
  readonly shape: { readonly buffer: ArrayBufferLike, readonly slots: number, readonly entries: number }
  readonly #room: number
  #bytes = 0
  #count = 0
  /** What the app was seen to have of its own in each folder, as it was last written here. */
  readonly #own = new Map<string, string>()

  /** `folders` hold the files, each above what is in it. Undefined where memory cannot be shared. */
  static of (files: readonly ShippedFile[], folders: Iterable<string>): ShippedNames | undefined {
    if (typeof SharedArrayBuffer === 'undefined') return undefined
    const above = [...folders].filter((path) => path !== '.').sort((one, other) => one.length - other.length)
    const entries = files.length + above.length + SPARE
    let slots = 1024
    while (slots < entries * 2) slots *= 2
    const bytes = files.reduce((sum, { path }) => sum + path.length, 0) + above.reduce((sum, path) => sum + path.length, 0) + SPARE_BYTES
    // A path with letters of more bytes is not kept, so its length is its bytes.
    const buffer = new SharedArrayBuffer((HEADER.WORDS + slots + entries * ENTRY.WORDS) * 4 + bytes)
    const names = new ShippedNames(buffer, slots, entries)
    const entryOf = new Map<string, number>()
    const folderOf = (path: string): number => { const slash = path.lastIndexOf('/'); return slash === -1 ? NOTHING : entryOf.get(path.slice(0, slash)) ?? UNKNOWN }
    for (const path of above) entryOf.set(path, names.#add(path, FLAG.FOLDER, folderOf(path)) ?? UNKNOWN)
    for (const { path, ask, size, mode, block, from } of files) {
      const entry = names.#add(path, ask ? FLAG.ASK : FLAG.FILE, folderOf(path))
      if (entry === undefined) continue
      const at = names.at(entry)
      names.words[at + ENTRY.BLOCK] = block
      names.words[at + ENTRY.FROM] = from
      names.words[at + ENTRY.SIZE] = size
      names.words[at + ENTRY.MODE] = mode
    }
    return names
  }

  private constructor (buffer: ArrayBufferLike, slots: number, entries: number) {
    super(buffer, slots, entries)
    this.shape = { buffer, slots, entries }
    this.#room = entries
  }

  #find (path: string): number {
    const bytes = encoder.encode(path)
    return this.find(bytes.reduce(step, BASIS), bytes, 0, bytes.length)
  }

  /** Undefined where the path is none that may be here: its folder then says nothing of what is not there. `above` is the entry of its folder. */
  #add (path: string, flags: number, above: number): number | undefined {
    const { words, text } = this
    const from = this.#bytes
    const { length } = path
    if (this.#count >= this.#room || from + length > text.length) { this.off(); return undefined }
    // Its names are looked at and written in one pass: there are tens of thousands of them.
    let hash = BASIS
    let begun = 0
    let plain = length <= MOST_PATH && above >= NOTHING && (above !== NOTHING || !path.includes('/'))
    for (let at = 0; at <= length && plain; at++) {
      const code = at === length ? SLASH : path.charCodeAt(at)
      if (code !== SLASH) plain = code < 128 && PLAIN[code] === 1
      else {
        const size = at - begun
        plain = size > 0 && size <= MOST_NAME && !(path.charCodeAt(begun) === DOT && (size === 1 || (size === 2 && path.charCodeAt(begun + 1) === DOT)))
        begun = at + 1
      }
      if (at === length) break
      text[from + at] = code
      hash = Math.imul(hash ^ (code >= 0x41 && code <= 0x5a ? code | 0x20 : code), 0x01000193)
    }
    if (!plain) {
      if (above >= 0) this.#flag(above, FLAG.MORE)
      return undefined
    }
    const entry = this.#count++
    const at = this.at(entry)
    words[at + ENTRY.HASH] = hash
    words[at + ENTRY.TEXT] = from
    words[at + ENTRY.LENGTH] = length
    words[at + ENTRY.PARENT] = above
    words[at + ENTRY.FLAGS] = flags
    this.#bytes += length
    words[HEADER.COUNT] = this.#count
    let slot = hash & this.mask
    while (words[this.slotsAt + slot] !== 0) slot = (slot + 1) & this.mask
    // Last: a thread that finds the entry finds all of it.
    Atomics.store(words, this.slotsAt + slot, entry + 1)
    return entry
  }

  #flag (entry: number, flag: number): void { Atomics.or(this.words, this.at(entry) + ENTRY.FLAGS, flag) }

  /** What is not there may be there now: said before a change begins, and once it is done. */
  over (): void { Atomics.add(this.words, HEADER.TURN, 1) }
  /** A folder the site ships may have come, gone or become something else in the app's own files. */
  otherFolders (): void { Atomics.add(this.words, HEADER.ERA, 1); this.over() }
  /** The kernel says everything from now on. */
  off (): void { Atomics.store(this.words, HEADER.OFF, 1) }
  get isOff (): boolean { return Atomics.load(this.words, HEADER.OFF) !== 0 }

  /** Something is kept of what is at `path` (a mode, a date, a link) that is not said here; with a `mode` that lets nobody through a folder, of all in it. */
  ask (path: string, mode = 0o700): void {
    const entry = this.#find(path)
    if (entry === NOTHING) return
    const isFolder = entry >= 0 && ((this.words[this.at(entry) + ENTRY.FLAGS] as number) & FLAG.FOLDER) !== 0
    if (entry === UNKNOWN || (isFolder && (mode & 0o100) === 0)) { this.off(); return }
    this.#flag(entry, FLAG.ASK)
  }

  /** Something not listed here is at `path`, outside the app's own files: the kernel says what it, or the first folder on the way that is not listed, is. */
  also (path: string): void {
    let above = NOTHING
    for (let end = path.indexOf('/'); ; end = path.indexOf('/', end + 1)) {
      const at = end === -1 ? path : path.slice(0, end)
      const entry = this.#find(at)
      if (entry === UNKNOWN) { this.off(); return }
      if (entry === NOTHING) {
        // A name in the root that is not listed is the kernel's to answer for anyway.
        if (above !== NOTHING) { this.#add(at, FLAG.ASK, above); this.over() }
        return
      }
      if (end === -1) { this.#flag(entry, FLAG.ASK); return }
      above = entry
    }
  }

  /** Whether the kernel is asked about `path`, and so about all that is below it. */
  asks (path: string): boolean {
    const entry = this.#find(path)
    return entry >= 0 && ((this.words[this.at(entry) + ENTRY.FLAGS] as number) & FLAG.ASK) !== 0
  }

  /** From here on threads look: what is kept of any path was told. */
  ready (): void { Atomics.store(this.words, HEADER.READY, 1) }

  get turn (): number { return Atomics.load(this.words, HEADER.TURN) }

  /** The folder `path` is as the app was seen to have it `age` ms ago, in `turn`: `own` are the names it has there, undefined for no such folder. */
  stamp (path: string, turn: number, age: number, own: readonly string[] | undefined): void {
    const entry = this.#find(path)
    if (entry < 0) return
    const { words } = this
    const at = this.at(entry)
    if (own !== undefined) {
      const listed = own.join('/')
      const before = this.#own.get(path)
      if (before !== listed) {
        for (const name of own) {
          const there = this.#find(`${path}/${name}`)
          if (there >= 0) this.#flag(there, FLAG.OWN)
          else if (there === UNKNOWN) this.off()
          else this.#add(`${path}/${name}`, FLAG.ASK, entry)
          // A name that found no room is not here to be found.
          if (this.isOff) return
        }
        const has = new Set(own)
        for (const name of before === undefined || before === '' ? [] : before.split('/')) {
          if (has.has(name)) continue
          const gone = this.#find(`${path}/${name}`)
          if (gone >= 0) Atomics.and(words, this.at(gone) + ENTRY.FLAGS, ~FLAG.OWN)
        }
        this.#own.set(path, listed)
      }
    }
    // One of the same turn says the same: who reads the new date with the old stamp is told nothing wrong.
    words[at + ENTRY.ERA] = Atomics.load(words, HEADER.ERA) + 1
    Atomics.store(words, at + ENTRY.AT, (now() - Math.ceil(age)) & CLOCK)
    Atomics.store(words, at + ENTRY.STAMP, ((turn & STAMPS) << 2) | (own === undefined ? KIND.LACKED : KIND.LISTED))
  }
}

export interface Shipped { readonly size: number, readonly mode: number, readonly isFile: boolean, readonly block: number, readonly from: number, readonly entry: number }

/** A thread's side. */
export class ShippedLook extends Names {
  readonly #ends = new Int32Array(MOST_PATH)
  readonly #hashes = new Int32Array(MOST_PATH)

  constructor ({ buffer, slots, entries }: ShippedNames['shape']) { super(buffer, slots, entries) }

  /** Whether the app has no folder there (LACKED), or all it has in it is here (LISTED), as far as a stamp says; 0 where none does. */
  #known (folder: number): number {
    const { words } = this
    const turn = Atomics.load(words, HEADER.TURN) & STAMPS
    const time = now()
    for (let entry = folder, below = NOTHING; entry >= 0; below = entry, entry = words[this.at(entry) + ENTRY.PARENT] as number) {
      const at = this.at(entry)
      const stamp = Atomics.load(words, at + ENTRY.STAMP)
      const age = (time - Atomics.load(words, at + ENTRY.AT)) & CLOCK
      if ((stamp & 3) === 0 || (stamp >>> 2) !== turn || age >= STAMP_MS) {
        if (below !== NOTHING && ((words[this.at(below) + ENTRY.FLAGS] as number) & FLAG.OWN) !== 0) return 0
        continue
      }
      if ((stamp & 3) === KIND.LACKED) return KIND.LACKED
      if (below === NOTHING) return KIND.LISTED
      return (Atomics.load(words, this.at(below) + ENTRY.FLAGS) & FLAG.OWN) === 0 ? KIND.LACKED : 0
    }
    return 0
  }

  /** Whether the way to `folder` was seen to lead through folders alone, and none of them changed since. */
  #leads (folder: number): boolean {
    return this.words[this.at(folder) + ENTRY.ERA] === Atomics.load(this.words, HEADER.ERA) + 1 || this.#known(folder) !== 0
  }

  /**
   * What is at the path that `bytes` hold from `begins` to a NUL or for `length`: its entry (a file of the site's, or a folder the app has not),
   * NOTHING, or UNKNOWN, which the kernel then says.
   */
  look (bytes: Uint8Array, begins: number, length?: number): number {
    const { words } = this
    if (Atomics.load(words, HEADER.READY) === 0 || Atomics.load(words, HEADER.OFF) !== 0) return UNKNOWN
    const most = Math.min(bytes.length, length === undefined ? bytes.length : begins + length)
    let hash = BASIS
    let parts = 0
    let begun = begins
    let end = begins
    for (; ; end++) {
      const byte = end < most ? bytes[end] as number : 0
      if (byte === 0 && end >= most && length === undefined) return UNKNOWN
      if (byte !== 0 && byte !== SLASH) {
        if (PLAIN[byte] !== 1 || end - begins >= MOST_PATH - 1) return UNKNOWN
        hash = step(hash, byte)
        continue
      }
      const size = end - begun
      if (size === 0 || size > MOST_NAME || (bytes[begun] === DOT && (size === 1 || (size === 2 && bytes[begun + 1] === DOT)))) return UNKNOWN
      this.#ends[parts] = end - begins
      this.#hashes[parts++] = hash
      if (byte === 0) { if (length !== undefined && end < most) return UNKNOWN; break }
      hash = step(hash, byte)
      begun = end + 1
    }
    const entry = this.find(hash, bytes, begins, end - begins)
    if (entry === UNKNOWN) return UNKNOWN
    if (entry >= 0) {
      const at = this.at(entry)
      const flags = Atomics.load(words, at + ENTRY.FLAGS)
      if ((flags & FLAG.ASK) !== 0) return UNKNOWN
      if ((flags & FLAG.FILE) !== 0) return (words[at + ENTRY.PARENT] as number) >= 0 && this.#leads(words[at + ENTRY.PARENT] as number) ? entry : UNKNOWN
      return this.#known(entry) === KIND.LACKED ? entry : UNKNOWN
    }
    // The nearest folder above that is here says whether anything can be there.
    for (let part = parts - 2; part >= 0; part--) {
      const above = this.find(this.#hashes[part] as number, bytes, begins, this.#ends[part] as number)
      if (above === NOTHING) continue
      if (above === UNKNOWN) return UNKNOWN
      const flags = Atomics.load(words, this.at(above) + ENTRY.FLAGS)
      if ((flags & FLAG.FOLDER) === 0 || (flags & (FLAG.ASK | FLAG.MORE)) !== 0 || this.#known(above) === 0) return UNKNOWN
      // Looked for again: a name of the app's own may have come before the stamp that was just read.
      for (let below = part + 1; below < parts; below++) if (this.find(this.#hashes[below] as number, bytes, begins, this.#ends[below] as number) !== NOTHING) return UNKNOWN
      return NOTHING
    }
    return UNKNOWN
  }

  about (entry: number): Shipped {
    const at = this.at(entry)
    const { words } = this
    return { entry, size: (words[at + ENTRY.SIZE] as number) >>> 0, mode: words[at + ENTRY.MODE] as number, isFile: ((words[at + ENTRY.FLAGS] as number) & FLAG.FILE) !== 0, block: words[at + ENTRY.BLOCK] as number, from: (words[at + ENTRY.FROM] as number) >>> 0 }
  }

  /** The number of the file or folder, which `of` works out of its path. */
  inode (entry: number, of: (path: string) => bigint): bigint {
    const at = this.at(entry)
    const { words } = this
    const [lowest, highest] = [Atomics.load(words, at + ENTRY.INO_LOW), Atomics.load(words, at + ENTRY.INO_HIGH)]
    // The mark of one that is written is in the half that is written last.
    if (highest < 0) return (BigInt(highest & 0x7fffffff) << 32n) | BigInt(lowest >>> 0)
    const from = words[at + ENTRY.TEXT] as number
    const number = of(String.fromCharCode(...this.text.subarray(from, from + (words[at + ENTRY.LENGTH] as number))))
    Atomics.store(words, at + ENTRY.INO_LOW, Number(number & 0xffffffffn) | 0)
    Atomics.store(words, at + ENTRY.INO_HIGH, Number(number >> 32n) | 0x80000000 | 0)
    return number
  }
}
