// Reading a file without a call to the kernel. The files the site ships never change and their bytes lie in shared memory, so
// a thread that has one open copies from it by itself: a large program reads its archives and its library some ten thousand times
// while it starts, a few bytes at a time, and where the computer is busy each call waits for the kernel's thread and then for
// its own. A file the program made is read the same way from a copy the kernel keeps while it is open (kernel/vfs/thread-copies.ts).
// A block shared by the kernel and the program's threads says which descriptors these are and where each file is read next;
// the kernel writes the first, both move the second.
//
// It also has a place for each connected socket, writing end of a pipe, event counter and epoll, which says what a thread may do
// with it by itself. One is the look that must not wait and finds nothing: an HTTP client asks so of each connection before it sends
// on it again, and an event loop asks its epoll at every turn while it has work. The other is a small write there is room for: the thread leaves
// the bytes in its channel (`post` in channel.ts) and goes on, as a write on Linux is done once the kernel has the bytes. Nobody
// can tell the difference, because the kernel does every write that was posted before it begins any other call, and a thread
// that would answer by itself asks the kernel while one is under way.
//
// And with the answer of an epoll goes what there is to read of the connections it names, where that is little. The thread's next read of one
// takes it from there and leaves the kernel the number of bytes, which it looks at before it does anything with the connection. Whatever
// happens to the connection meanwhile ends the offer, and so does a read by anybody else.

/** Descriptors from here on are the kernel's to answer. */
const DESCRIPTORS = 1024
/** Open files at once; each has a word for which file it is, and two for its position. */
const OPEN_FILES = 512
const FREE = -1
/** In place of the number of a file of the list: it lies in the copies. */
export const COPY = -2
/** In the same place: its bytes are the kernel's to answer, and only where it is read next is a thread's to move. */
export const PLACE_ONLY = -3
/** Of the open files, how many may have no more than their place here: files whose bytes threads read come first. */
const MOST_PLACE_ONLY = 256
/** Where the positions begin, in units of 8 bytes. */
const POSITIONS = (DESCRIPTORS + OPEN_FILES) / 2
/** Places the block has; files past them are the kernel's to answer. */
const PLACES = 1024
const PLACES_AT = DESCRIPTORS + OPEN_FILES * 3
/**
 * A place's words: whose it is (0 for nobody's), what a look finds, how many bytes the file takes now, and what became of the input a thread was
 * handed (`offer`): the number of the offer while it stands, 0 for none, and below 0 the bytes a thread took of it.
 */
const PLACE = { ID: 0, LOOK: 1, ROOM: 2, AHEAD: 3 } as const
const PLACE_WORDS = 4
/** In LOOK: the bits of what a look finds. Those above count how often it was told, so that a thread sees whether anything happened since. */
const LOOK_BITS = 3
const LOOK_MASK = (1 << LOOK_BITS) - 1
/** What a look at a place finds: the kernel has to say; nothing to read; an event counter, which takes numbers alone; an epoll with nothing to tell. */
export const LOOK = { ASK: 0, QUIET: 1, COUNTER: 2, IDLE: 3 } as const
/** The bytes of a number an event counter takes. */
const COUNTED = 8
/** How often a place is given out before its numbers come again. */
const TURNS = 2_000_000
/** Of each open file: where it begins in the bytes it lies in, and how long it is. */
const PARTS_AT = PLACES_AT + PLACES * PLACE_WORDS
/** Of each copy: whether a thread read it since the kernel last looked. */
const READ_AT = PARTS_AT + OPEN_FILES * 2
const WORDS = READ_AT + OPEN_FILES
/** The most the copies of one program take together. */
export const COPIES_MOST = 1 << 26

/** Memory for the copies, which grows as they need it and every thread sees grow; undefined where the browser has none that does. */
function roomForCopies (): SharedArrayBuffer | undefined {
  if (!('grow' in SharedArrayBuffer.prototype)) return undefined
  return new (SharedArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => SharedArrayBuffer)(0, { maxByteLength: COPIES_MOST })
}
/** Of the posted writes: the number the next one takes, how many were posted, how many are done; and whether none may be posted. */
const WRITES = { NEXT: 0, POSTED: 1, DONE: 2, HELD: 3 } as const
/** The largest write a thread posts: a larger one takes longer to copy once more than to wait for. */
const MOST_POSTED = 1 << 14

/** Input of an open file that a thread may take by itself: the place, the offer's number, and the place's LOOK as it was then. */
export interface Offer { readonly id: number, readonly number: number, readonly look: number }

/** An offer with the bytes it is of: all there were to read. */
export interface Ahead extends Offer { readonly data: Uint8Array }

/** The most input that is handed over ahead, of one file and of all that one answer tells of: a larger read costs more in copies than its call does. */
export const MOST_AHEAD = 1 << 14
const AHEAD_HEAD = 4

/** `ahead` as the bytes an answer carries. */
export function aheadMessage (ahead: readonly Ahead[]): Uint8Array {
  const message = new Uint8Array(ahead.reduce((sum, { data }) => sum + AHEAD_HEAD * 4 + Math.ceil(data.length / 4) * 4, 0))
  let at = 0
  for (const { id, number, look, data } of ahead) {
    new Int32Array(message.buffer, at, AHEAD_HEAD).set([id, number, look, data.length])
    message.set(data, at + AHEAD_HEAD * 4)
    at += AHEAD_HEAD * 4 + Math.ceil(data.length / 4) * 4
  }
  return message
}

/** The reverse, by the place. */
export function aheadIn (message: Uint8Array): Map<number, Ahead> {
  const found = new Map<number, Ahead>()
  for (let at = 0; at < message.length;) {
    const [id, number, look, length] = new Int32Array(message.buffer, message.byteOffset + at, AHEAD_HEAD) as unknown as [number, number, number, number]
    const from = at + AHEAD_HEAD * 4
    found.set(id, { id, number, look, data: message.subarray(from, from + length) })
    at = from + Math.ceil(length / 4) * 4
  }
  return found
}

/** An open file that takes posted writes. */
export interface TakesPosted {
  /** Takes all of `data`, whatever became of the file since the thread found room in it. The bytes are the caller's again afterwards. */
  takePosted (data: Uint8Array): void
}

/** What a file lies in: `file` is its number in the list every thread has, one for each block of shared memory, where archives hold many files. */
export interface SharedPart { readonly file: number, readonly from: number, readonly size: number }

/** Files in smaller blocks are left to the kernel: each block is sent to every thread. */
export const LEAST_BYTES = 1 << 15

/**
 * Where an open file is read next, as it was at one moment: its lower half is the position, and its upper half counts the
 * times the place was taken and given back. A thread may be in the middle of a read while its file is closed and the place given to
 * another: `move` then finds another count and moves nothing, where it would else have taken bytes from the new file's reader, and
 * `sameFile` says that what was copied may be another file's.
 */
export type PlaceNow = bigint
/** Whether a place is still the same open file's, wherever it is read next. */
export const sameFile = (one: PlaceNow, other: PlaceNow): boolean => one >> 32n === other >> 32n
export const positionOf = (now: PlaceNow): number => Number(now & 0xffffffffn)

/** The count of the writes that threads of a family posted: one for all its programs, since one may have told another of what it wrote. */
export class PostedWrites {
  readonly #words: Int32Array

  constructor (readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT)) {
    this.#words = new Int32Array(buffer)
  }

  /** The number of the next one, by which the kernel does them in order. */
  next (): number { return Atomics.add(this.#words, WRITES.NEXT, 1) }
  posted (): void { Atomics.add(this.#words, WRITES.POSTED, 1) }

  /** Whether one was posted that the kernel has not done yet. */
  get underWay (): boolean {
    return Atomics.load(this.#words, WRITES.POSTED) !== Atomics.load(this.#words, WRITES.DONE)
  }

  /** How many were posted so far. */
  get count (): number { return Atomics.load(this.#words, WRITES.POSTED) }

  /**
   * One is done; with `count`, all of the first so many, where no thread was about to post one. The count is one read before the
   * threads were looked at: one that waited then may have woken and posted since.
   */
  done (count?: number): void {
    if (count === undefined) Atomics.add(this.#words, WRITES.DONE, 1)
    else Atomics.store(this.#words, WRITES.DONE, count)
  }

  /** Whether none may be posted: while something waits that must be told of before them. */
  hold (held: boolean): void { Atomics.store(this.#words, WRITES.HELD, held ? 1 : 0) }
  get held (): boolean { return Atomics.load(this.#words, WRITES.HELD) !== 0 }
}

export class SharedReads {
  readonly #words: Int32Array
  readonly #positions: BigUint64Array
  /** The kernel's: whose each place is, and how often one was given out. */
  readonly #takers: Array<TakesPosted | undefined> = []
  #given = 0

  #offers = 0
  readonly #placeOnly = new Set<number>()

  #over = false
  /** The kernel's: hears of a read that a thread made by itself, of so many bytes. */
  onRead: ((bytes: number) => void) | undefined

  /** `ships`: the program's threads have the bytes of the files the site ships. */
  constructor (readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(WORDS * 4), fresh = false, readonly writes = new PostedWrites(), readonly ships = true, readonly copies: SharedArrayBuffer | undefined = fresh ? roomForCopies() : undefined) {
    this.#words = new Int32Array(buffer)
    this.#positions = new BigUint64Array(buffer)
    if (fresh) for (let slot = 0; slot < OPEN_FILES; slot++) this.#words[DESCRIPTORS + slot] = FREE
  }

  // ---- The kernel's ----

  /** A place for an open file, which is that part of one of the list; undefined where all are taken. */
  open ({ file, from, size }: SharedPart): number | undefined {
    if (file === PLACE_ONLY && this.#placeOnly.size >= MOST_PLACE_ONLY) return undefined
    for (let slot = 0; slot < OPEN_FILES; slot++) {
      if (this.#words[DESCRIPTORS + slot] !== FREE) continue
      // The file before the count: who sees the new count sees the new file.
      Atomics.store(this.#words, PARTS_AT + slot * 2, from)
      Atomics.store(this.#words, PARTS_AT + slot * 2 + 1, size)
      Atomics.store(this.#words, READ_AT + slot, 0)
      Atomics.store(this.#words, DESCRIPTORS + slot, file)
      if (file === PLACE_ONLY) this.#placeOnly.add(slot)
      this.#counted(slot)
      return slot
    }
    return undefined
  }

  /** Gives the place back, and answers where the file was read next. No thread moves it, or takes what it copied for the file's, from now on. */
  close (slot: number): number {
    // Before the count: who sees the new count sees that nothing is there.
    Atomics.store(this.#words, DESCRIPTORS + slot, FREE)
    this.#placeOnly.delete(slot)
    return this.#counted(slot)
  }

  /** The file there is so long now, its bytes up to there in place. */
  resize (slot: number, size: number): void { Atomics.store(this.#words, PARTS_AT + slot * 2 + 1, size) }

  /** The count is raised and the position 0; answers the position there was. */
  #counted (slot: number): number {
    for (;;) {
      const now = this.now(slot)
      if (Atomics.compareExchange(this.#positions, POSITIONS + slot, now, BigInt.asUintN(64, ((now >> 32n) + 1n) << 32n)) === now) return positionOf(now)
    }
  }

  /** No descriptor names the place any more. */
  forget (slot: number): void {
    for (let fd = 0; fd < DESCRIPTORS; fd++) if (this.#words[fd] === slot + 1) Atomics.store(this.#words, fd, 0)
  }

  /** Whether a thread read the copy there since this was last asked. */
  wasRead (slot: number): boolean { return Atomics.exchange(this.#words, READ_AT + slot, 0) !== 0 }

  /** What `fd` is from now on: an open file in its place, or nothing a thread may read by itself. */
  put (fd: number, slot: number | undefined): void {
    if (fd >= 0 && fd < DESCRIPTORS) Atomics.store(this.#words, fd, slot === undefined ? 0 : slot + 1)
  }

  /** A place for a file, by a number no other file had lately; it says that the kernel has to be asked until `tell` says otherwise. */
  openPlace (taker?: TakesPosted): number | undefined {
    for (let tried = 0; tried < PLACES; tried++) {
      const id = this.#given + 1
      this.#given = (this.#given + 1) % (PLACES * TURNS)
      const at = this.#placeAt(id)
      if (this.#words[at + PLACE.ID] !== 0) continue
      this.tell(id, LOOK.ASK, 0)
      Atomics.store(this.#words, at + PLACE.AHEAD, 0)
      Atomics.store(this.#words, at + PLACE.ID, id)
      this.#takers[(id - 1) % PLACES] = taker
      return id
    }
    return undefined
  }

  closePlace (id: number): void {
    Atomics.store(this.#words, this.#placeAt(id) + PLACE.ID, 0)
    this.#takers[(id - 1) % PLACES] = undefined
  }

  /** What `fd` is from now on: the file in that place. */
  putPlace (fd: number, id: number | undefined): void {
    if (fd >= 0 && fd < DESCRIPTORS) Atomics.store(this.#words, fd, id === undefined ? 0 : -id)
  }

  /** What a look finds, and how many bytes the file surely takes. Told as either changes, before whoever changed it hears that it did. */
  tell (id: number, look: number, room: number): void {
    const at = this.#placeAt(id)
    Atomics.store(this.#words, at + PLACE.LOOK, (((this.#words[at + PLACE.LOOK] as number) & ~LOOK_MASK) + (1 << LOOK_BITS)) | look)
    Atomics.store(this.#words, at + PLACE.ROOM, Math.min(room, MOST_POSTED))
  }

  takerOf (id: number): TakesPosted | undefined {
    return this.#words[this.#placeAt(id) + PLACE.ID] === id ? this.#takers[(id - 1) % PLACES] : undefined
  }

  /** Hands a thread what may be read there now: it takes it by itself while nothing has happened to the file (`takeAhead`). One offer stands at a time. */
  offer (id: number): Offer {
    const at = this.#placeAt(id)
    const number = this.#offers = this.#offers % 0x3fffffff + 1
    Atomics.store(this.#words, at + PLACE.AHEAD, number)
    return { id, number, look: Atomics.load(this.#words, at + PLACE.LOOK) }
  }

  /**
   * The program is over, or another takes its place: nobody reads this any more. A thread of it may not have seen that yet, in the middle of taking
   * what it was offered, which is for whoever else has the connection now.
   */
  end (): void {
    this.#over = true
    if (this.#offers === 0) return
    for (let place = 0; place < PLACES; place++) {
      const at = PLACES_AT + place * PLACE_WORDS + PLACE.AHEAD
      const now = Atomics.load(this.#words, at)
      // What was taken before is still to be told (`taken`).
      if (now > 0) Atomics.compareExchange(this.#words, at, now, 0)
    }
  }

  get over (): boolean { return this.#over }

  /** How many bytes a thread took of what it was offered, told once. With `back` the offer ends, as before whatever else reads there. */
  taken (id: number, back: boolean): number {
    const at = this.#placeAt(id) + PLACE.AHEAD
    const now = Atomics.load(this.#words, at)
    if (now === 0 || (now > 0 && !back)) return 0
    const last = Atomics.exchange(this.#words, at, 0)
    if (last >= 0) return 0
    this.onRead?.(-last)
    return -last
  }

  // ---- Everybody's ----

  #placeAt (id: number): number { return PLACES_AT + ((id - 1) % PLACES) * PLACE_WORDS }

  /** The place `fd` is in, 0 for none. */
  placeOf (fd: number): number {
    const word = fd >= 0 && fd < DESCRIPTORS ? Atomics.load(this.#words, fd) : 0
    return word < 0 ? -word : 0
  }

  /** Whether `fd` is in a place. */
  has (fd: number): boolean { return this.placeOf(fd) !== 0 }

  /** Whether a look at `fd` finds `look`: for QUIET a connected socket with nothing to read, no end and no error. */
  finds (fd: number, look: number): boolean {
    const id = this.placeOf(fd)
    // First whether a write is posted: it may be to this very socket, by a thread this one has heard from.
    if (id === 0 || this.writes.underWay) return false
    const at = this.#placeAt(id)
    return (Atomics.load(this.#words, at + PLACE.LOOK) & LOOK_MASK) === look && Atomics.load(this.#words, at + PLACE.ID) === id
  }

  /** Takes `length` bytes of what was offered of `fd`, `all` of it or a part; false where the kernel has to be asked. */
  takeAhead (fd: number, { id, number, look }: Offer, length: number, all: boolean): boolean {
    // A posted write may be to the other end of this very connection.
    if (this.placeOf(fd) !== id || this.writes.underWay) return false
    const at = this.#placeAt(id)
    if (Atomics.load(this.#words, at + PLACE.LOOK) !== look || Atomics.compareExchange(this.#words, at + PLACE.AHEAD, number, -length) !== number) return false
    // Nothing is left to read, unless the kernel has told of more meanwhile.
    if (all) Atomics.compareExchange(this.#words, at + PLACE.LOOK, look, (look & ~LOOK_MASK) | LOOK.QUIET)
    return true
  }

  /**
   * The place a write of `length` bytes to `fd` may be posted to, which takes them of its room, or 0 where the kernel has to be asked. `top` answers the last byte,
   * which is asked of an event counter's number: the largest is refused.
   */
  takes (fd: number, length: number, top: () => number): number {
    const id = this.placeOf(fd)
    if (id === 0 || length === 0 || this.writes.held) return 0
    const at = this.#placeAt(id)
    if ((Atomics.load(this.#words, at + PLACE.LOOK) & LOOK_MASK) === LOOK.COUNTER && (length !== COUNTED || top() >= 0x80)) return 0
    for (;;) {
      const room = Atomics.load(this.#words, at + PLACE.ROOM)
      if (length > room || Atomics.load(this.#words, at + PLACE.ID) !== id) return 0
      // Another thread may be about to post there too.
      if (Atomics.compareExchange(this.#words, at + PLACE.ROOM, room, room - length) === room) return id
    }
  }

  /** The place of the open file `fd` is, or -1. */
  slotOf (fd: number): number { return fd >= 0 && fd < DESCRIPTORS ? Atomics.load(this.#words, fd) - 1 : -1 }

  /** The copy there is being read. */
  reading (slot: number): void { if (Atomics.load(this.#words, READ_AT + slot) === 0) Atomics.store(this.#words, READ_AT + slot, 1) }

  /** Which file of the list is open there, or lies in it, `COPY`, `PLACE_ONLY`, or -1; and which part of it that is. */
  fileOf (slot: number): number { return Atomics.load(this.#words, DESCRIPTORS + slot) }
  beginsAt (slot: number): number { return Atomics.load(this.#words, PARTS_AT + slot * 2) >>> 0 }
  sizeOf (slot: number): number { return Atomics.load(this.#words, PARTS_AT + slot * 2 + 1) >>> 0 }

  now (slot: number): PlaceNow { return Atomics.load(this.#positions, POSITIONS + slot) }
  /** Moves the file to `to` where nobody has moved it since `now`, and it is still the file the place is for. */
  move (slot: number, now: PlaceNow, to: number): boolean {
    return Atomics.compareExchange(this.#positions, POSITIONS + slot, now, (now & ~0xffffffffn) | BigInt(to)) === now
  }
}
