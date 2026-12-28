// SQLite's lock states between realms (the page, threads, forked children),
// kept in the folder `<database>.lock`. README.md, "Locks", states the
// protocol; what each name in the folder is:
//
// - `s-<name>`, a thread's mark: one byte, 1 while it holds a shared lock.
// - `p-<name>`, a page's mark: a folder, which holds `1` while the page holds
//   a shared lock. A page has only calls by path, and its whole-file write
//   makes the folders above it: a mark made that way could come back after
//   another realm cleared it. `mkdir` in a folder that is gone fails.
// - `state`: whether a writer is RESERVED, whether it is PENDING, a number
//   each writer moves, the writer's name, and a number moved when the database
//   is about to be replaced by another file. Only `w`'s holder writes it.
// - `w`: the writers' mutex. It is the folder `n-<name>` of the one that holds
//   it, moved there in one call, so it always says whose it is.
// - `c`: the mutex of whoever clears a dead writer.
//
// A reader writes its mark and then reads `state`; a writer writes PENDING and
// then reads every mark. The files are served one call at a time, so one of the
// two sees the other. A mark cleared for its age is moved first and its age read
// again after: one that woke up either finds its mark gone, or is seen awake.

import { isUnanswered, type SqliteFile, type SqliteFiles } from './files.js'
import { lockTiming, pause } from './lock-timing.js'
import { LAST_CALL_MS, hasEnded, holderLock, lastCallsLeft, ownRealm, webLocks } from './realm-presence.js'
import { carriedOutBefore } from '../worker/call-deadline.js'

const STATE_SIZE = 64
const RESERVED = 0
const PENDING = 1
const SEQUENCE = 2
const REPLACED = 6
const WRITER = 8
const WRITER_SIZE = STATE_SIZE - WRITER

const DEAD = '.dead'
/** How many times a call that found the folder moving under it starts again. */
const ATTEMPTS = 50

/** The realm a name belongs to: `<realm>.<number>`. */
const realmOf = (name: string): string => name.split('.')[0] ?? ''
const isMark = (entry: string): boolean => entry.startsWith('s-') || entry.startsWith('p-')
/** Whose mark `entry` is, moved aside or not. */
const nameOf = (entry: string): string => entry.slice(2, entry.endsWith(DEAD) ? -DEAD.length : undefined)
export const takenOver = (): Error => new Error('the database lock was taken over: this thread was silent for too long while holding it')
const isGone = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

function randomHex (bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A realm may run two copies of this module, one in each of its bundles: their marks differ by this. */
const copy = randomHex(3)
let marks = 0

const joined = new Set<FolderLock>()
let exitHooked = false

/** A realm that ends on its own lets go of what it holds, as a process that exits does. */
function hookExit (): void {
  if (exitHooked) return
  exitHooked = true
  // A page that reloads or closes lets go too, after its posted writes are settled (fs/sync-agent.ts heard it first): a
  // journal it leaves is played back by the next opener. One kept for going back keeps its lock.
  const page = globalThis as unknown as { document?: unknown, addEventListener?: (name: string, listener: (event: { persisted?: boolean }) => void) => void }
  if (page.document !== undefined) page.addEventListener?.('pagehide', (event) => { if (event.persisted !== true) for (const lock of [...joined]) lock.leave() })
  const host = (globalThis as unknown as { process?: { once?: (event: string, listener: () => void) => void } }).process
  host?.once?.('exit', () => { for (const lock of [...joined]) lock.leave() })
}

interface State { reserved: boolean, pending: boolean, sequence: number, writer: string, replaced: number }

/** This realm's mark. `set` throws `ENOENT` where the mark is a page's and was cleared. */
interface Mark { readonly entry: string, set (reading: boolean): void, close (): void }

interface Mine { readonly name: string, readonly mark: Mark, readonly state: SqliteFile }

/** The state of a folder nobody has written, or that was cut short: numbers no realm can have seen in it. */
function unseen (): State {
  const [high, low, replaced] = crypto.getRandomValues(new Uint16Array(3)) as unknown as [number, number, number]
  return { reserved: false, pending: false, sequence: high * 0x10000 + low, writer: '', replaced }
}

export class FolderLock {
  readonly #files: SqliteFiles
  readonly #folder: string
  /** This realm's part of the folder, once joined: its name, its mark and `state`. */
  #mine: Mine | undefined
  /** Whether `n-<name>`, what this realm moves to `w`, is there. */
  #token = false
  /** The other threads' marks, held open by the writer that reads them. */
  readonly #others = new Map<string, SqliteFile>()
  #active = false
  #writing = false
  /** What this realm held was taken from it: it joins again only to share anew, never in the middle of what it had begun. */
  #lost = false
  /** The mutex could not be given back: the next call that can does it. */
  #owed = false
  /** When a lock was last refused: a caller that asks again soon after is waiting by itself. */
  #refused = -Infinity
  /** When the mark was last written, by the clock that never jumps and by the one its age is told with. */
  #beaten = 0
  #beatenAt = 0
  #clean: number | undefined
  /** The writer and the count the state said when this realm last looked, a writer's that has not ended too. */
  #seen: string | undefined
  /** Whether nobody had written since this realm last looked when it took the writers' mutex. */
  #current = false
  /** Whether other realms had the database open when this one last kept them out. */
  #company = false
  /** The state's count of replaced files, as this realm last saw it. */
  #generation: number | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  readonly #seenAlive = new Set<string>()
  readonly #probing = new Set<string>()

  constructor (files: SqliteFiles, database: string) {
    this.#files = files
    this.#folder = `${database}.lock`
  }

  // ---- this realm's part ---------------------------------------------------

  #threadMark (name: string): Mark {
    const entry = `s-${name}`
    const path = `${this.#folder}/${entry}`
    this.#files.touch(path)
    const file = this.#files.open(path, 'readwrite', true)
    file.write(0, new Uint8Array(1))
    return { entry, set: (reading) => { file.write(0, new Uint8Array([reading ? 1 : 0])) }, close: () => { file.close() } }
  }

  #pageMark (name: string): Mark {
    const entry = `p-${name}`
    const path = `${this.#folder}/${entry}`
    this.#files.makeFolder(path)
    return {
      entry,
      set: (reading) => {
        if (reading) {
          // One already there is a beat: what is made and removed in the folder is its time.
          if (this.#files.makeFolder(`${path}/1`)) return
          this.#files.makeFolder(`${path}/b`)
          this.#files.removeFolder(`${path}/b`)
        } else if (this.#files.exists(`${path}/1`)) this.#files.removeFolder(`${path}/1`)
      },
      close: () => {}
    }
  }

  /** Makes this realm's mark. A folder being removed by its last user is waited for by coming back later. */
  #join (): Mine {
    if (this.#mine !== undefined) return this.#mine
    if (this.#lost) throw takenOver()
    hookExit()
    const name = `${ownRealm()}.${copy}${String(++marks)}`
    for (let attempt = 0; ; attempt++) {
      let mark: Mark | undefined
      try {
        this.#files.makeFolder(this.#folder)
        this.#now()
        mark = this.#files.byPath === true ? this.#pageMark(name) : this.#threadMark(name)
        const state = this.#files.open(`${this.#folder}/state`, 'create', true)
        // The folder may have been moved away and made again between two of these calls.
        if (this.#files.modified(`${this.#folder}/${mark.entry}`) === undefined) {
          state.close()
          throw Object.assign(new Error(`the lock folder ${this.#folder} keeps being removed`), { code: 'ENOENT' })
        }
        this.#mine = { name, mark, state }
        joined.add(this)
        return this.#mine
      } catch (error) {
        try { mark?.close() } catch { /* already gone */ }
        // The folder was moved away between two of these calls.
        if (attempt >= ATTEMPTS || !isGone(error)) throw error
        pause(Math.min(attempt, 10))
      }
    }
  }

  #now (): void {
    this.#beaten = performance.now()
    this.#beatenAt = Date.now()
  }

  /**
   * Writes this realm's mark; false when another realm had cleared it, and then nothing is held any more. The time is
   * taken before the mark is written, so the mark is never older than this realm believes. After a silence the mark is
   * looked for once it is written: found, it was written before any realm could move it, which then sees that it was.
   */
  #beat (): boolean {
    const mine = this.#mine
    if (mine === undefined) return false
    const late = this.#silent()
    this.#now()
    try {
      mine.mark.set(this.#active)
      if (!late || this.#marked()) return true
    } catch (error) {
      if (!isGone(error)) throw error
    }
    this.#drop()
    return false
  }

  /** Whether the mark was last written long enough ago that another realm may be about to clear it. A computer that slept shows on one clock only. */
  #silent (): boolean {
    const most = lockTiming.staleMs / 4
    return performance.now() - this.#beaten > most || Math.abs(Date.now() - this.#beatenAt) > most
  }

  /** Whether this realm's mark is still in the folder: one taken for dead had it moved. */
  #marked (): boolean {
    return this.#mine !== undefined && this.#files.modified(`${this.#folder}/${this.#mine.mark.entry}`) !== undefined
  }

  /** While a lock is held on an idle event loop, a timer keeps the beat; a busy one beats from its file calls. */
  #keepBeating (): void {
    const held = this.#active || this.#writing
    if (held && this.#timer === undefined) {
      this.#timer = setInterval(() => { try { this.verify() } catch { /* the file calls are gone */ } }, Math.max(lockTiming.staleMs / 5, 1))
      ;(this.#timer as unknown as { unref?: () => void }).unref?.()
    } else if (!held) {
      clearInterval(this.#timer)
      this.#timer = undefined
    }
  }

  /** Forgets this realm's part of the folder, without touching it. */
  #drop (): void {
    const mine = this.#mine
    if (mine === undefined) return
    this.#mine = undefined
    this.#lost = this.#active || this.#writing
    this.#clean = undefined
    this.#generation = undefined
    this.#token = false
    this.#owed = false
    this.#active = false
    this.#writing = false
    this.#keepBeating()
    joined.delete(this)
    for (const file of [mine.mark, mine.state, ...this.#others.values()]) {
      try { file.close() } catch { /* already gone */ }
    }
    this.#others.clear()
  }

  // ---- the state -----------------------------------------------------------

  /** The state, or `undefined` where it is being written: a page writes its files whole, so one may be met emptied. */
  #read (): State | undefined {
    const bytes = this.#join().state.read(0, STATE_SIZE)
    if (bytes.length < STATE_SIZE) return undefined
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return {
      reserved: bytes[RESERVED] === 1,
      pending: bytes[PENDING] === 1,
      sequence: view.getUint32(SEQUENCE),
      writer: new TextDecoder().decode(bytes.slice(WRITER, WRITER + WRITER_SIZE)).replaceAll('\0', ''),
      replaced: view.getUint16(REPLACED)
    }
  }

  /** Only for the holder of `w`. */
  #write (state: State): void {
    const bytes = new Uint8Array(STATE_SIZE)
    bytes[RESERVED] = state.reserved ? 1 : 0
    bytes[PENDING] = state.pending ? 1 : 0
    new DataView(bytes.buffer).setUint32(SEQUENCE, state.sequence)
    bytes.set(new TextEncoder().encode(state.writer).subarray(0, WRITER_SIZE), WRITER)
    new DataView(bytes.buffer).setUint16(REPLACED, state.replaced)
    const { state: file } = this.#join()
    this.#held(() => { file.write(0, bytes) })
  }

  // ---- the writers' mutex --------------------------------------------------

  /** The name of the mutex's holder, or `undefined` when it is free. */
  #writer (): string | undefined {
    try {
      return this.#files.list(`${this.#folder}/w`)[0]
    } catch (error) {
      if (isGone(error)) return undefined
      throw error
    }
  }

  /** Runs `call`, refused when it would be carried out so late that what this realm holds may be another's. */
  #held<T> (call: () => T): T {
    if (!this.verify()) throw takenOver()
    return carriedOutBefore(this.deadline, call)
  }

  /** Moves this realm's folder to `w`: only one can. */
  #take (): boolean {
    const { name } = this.#join()
    const token = `${this.#folder}/n-${name}`
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!this.#token) {
        this.#files.makeFolder(token)
        this.#files.makeFolder(`${token}/${name}`)
        this.#token = true
      }
      try {
        this.#held(() => { this.#files.rename(token, `${this.#folder}/w`) })
        this.#token = false
        return true
      } catch {
        const writer = this.#writer()
        // One it could not give back.
        if (writer === name) {
          if (this.#token) this.#files.removeFolder(token)
          this.#token = false
          return true
        }
        if (writer !== undefined) return false
        // Free by now; or it is this realm's folder that is gone, and making it says whether the rest is.
        this.#token = false
      }
    }
    return false
  }

  #give (): void {
    const { name } = this.#join()
    this.#owed = true
    this.#held(() => { this.#files.rename(`${this.#folder}/w`, `${this.#folder}/n-${name}`) })
    this.#token = true
    this.#owed = false
  }

  /** Takes the mutex, a dead writer's too. */
  #takeOver (): boolean {
    if (this.#take()) return true
    const writer = this.#writer()
    return (writer === undefined || this.#clearIfDead(writer)) && this.#take()
  }

  /** Runs `make` while no other realm writes; not at all when one does. */
  asWriter (make: () => void): void {
    if (!this.#take()) return
    try {
      this.#held(make)
    } finally {
      this.#give()
    }
  }

  /** Writes a state a dead writer left, or one nobody has written, clean. `false` when another realm has the mutex. */
  #repair (): boolean {
    if (!this.#take()) return false
    this.#owed = true
    const left = this.#read()
    if (left === undefined || left.pending || left.reserved) {
      const from = left ?? unseen()
      this.#write({ ...from, reserved: false, pending: false, sequence: (from.sequence + 1) >>> 0, writer: '' })
    }
    this.#give()
    return true
  }

  // ---- SQLite's lock states ------------------------------------------------

  /** One try at the shared lock: the state it was taken under, or whether to try at once or to wait for a writer. */
  #trySharing (): State | 'again' | 'busy' {
    this.#lost = false
    try {
      const { name } = this.#join()
      if (this.#owed && this.#writer() === name) this.#give()
      this.#active = true
      if (!this.#beat()) return 'again'
      const state = this.#read()
      // Asleep since the mark was written, this realm may have had it cleared before `state` was read.
      if (state !== undefined && !state.pending) return this.verify() ? state : 'again'
      this.#active = false
      if (!this.#beat()) return 'again'
      // The folder may be one its last user is removing: then what is held open of it is of no use any more.
      if (!this.#marked()) { this.#drop(); return 'again' }
      const writer = this.#writer()
      if (writer === undefined) return this.#repair() ? 'again' : 'busy'
      return writer !== name && this.#clearIfDead(writer) ? 'again' : 'busy'
    } catch (error) {
      if (!isGone(error)) throw error
      this.#drop()
      return 'again'
    }
  }

  /**
   * Takes the shared lock. `false` is SQLITE_BUSY: a writer is PENDING. Otherwise whether a writer may have
   * changed the files since this realm last held it, and whether the database may be another file since.
   */
  share (): false | { readonly changed: boolean, readonly replaced: boolean } {
    const until = this.#grace()
    let state: State | 'again' | 'busy' = this.#trySharing()
    for (let attempt = 1; typeof state === 'string'; attempt++) {
      if (attempt > ATTEMPTS || (state === 'busy' && performance.now() >= until)) { this.#refused = performance.now(); return false }
      pause(Math.min(attempt, 10))
      state = this.#trySharing()
    }
    this.#keepBeating()
    const { writer, replaced } = state
    if (writer !== '' && realmOf(writer) !== ownRealm() && !this.#seenAlive.has(realmOf(writer))) this.#probe(realmOf(writer))
    const found = {
      changed: this.#look(state),
      // One that has just joined opened the database before it held any lock.
      replaced: this.#generation === undefined || this.#generation !== replaced
    }
    this.#generation = replaced
    return found
  }

  /** Whether this realm holds the shared lock. */
  get active (): boolean { return this.#active }

  /**
   * Asked by a realm that holds the shared lock already: whether a write that has ended since it last looked may have changed
   * the files. One that has not ended then is told of when it has.
   */
  ended (): boolean {
    const state = this.#read()
    const seen = state === undefined ? undefined : `${state.writer} ${String(state.sequence)}`
    const same = seen !== undefined && seen === this.#seen
    this.#look(state)
    return !same
  }

  /** Remembers `state` as the one the files were read under; answers whether a writer may have changed them since the last. */
  #look (state: State | undefined): boolean {
    const clean = state === undefined || state.writer !== '' ? undefined : state.sequence
    const moved = clean === undefined || clean !== this.#clean
    this.#clean = clean
    this.#seen = state === undefined ? undefined : `${state.writer} ${String(state.sequence)}`
    return moved
  }

  /** Asked by a realm that holds the shared lock already: whether a writer may have changed the files since it last looked. */
  moved (): boolean {
    return this.#look(this.#read())
  }

  /** Says the database is about to be another file, for a realm that holds EXCLUSIVE: before, so that a realm killed in between is not one whose replacement nobody hears of. */
  replaced (): void {
    const state = this.#read() ?? unseen()
    const replaced = (state.replaced + 1) & 0xffff
    this.#write({ ...state, replaced })
    this.#generation = replaced
  }

  /** After what the shared lock found could not be read: whoever takes it next finds the files changed. */
  forget (): void {
    this.#clean = undefined
    this.#generation = undefined
    this.unshare()
  }

  unshare (): void {
    if (!this.#active) return
    this.#active = false
    this.#keepBeating()
    this.#beat()
  }

  /** Takes the writers' mutex, saying RESERVED unless this is a recovery, which SQLite does without it. */
  reserve (reserved: boolean): boolean {
    if (!this.#takeOver()) return false
    this.#writing = true
    try {
      if (!this.verify()) throw takenOver()
      const before = this.#read() ?? unseen()
      this.#current = before.writer === '' && before.sequence === this.#clean
      this.#write({ reserved, pending: false, sequence: (before.sequence + 1) >>> 0, writer: this.#join().name, replaced: before.replaced })
    } catch (error) {
      this.#writing = false
      this.#owed = true
      throw error
    }
    this.#keepBeating()
    return true
  }

  /** Whether what this realm knew of the files when it took the writers' mutex was what the last writer left. */
  get current (): boolean { return this.#current }

  /** Until when a refusal waits: not at all for one that follows another, as SQLite's busy handler's tries do, so `timeout` keeps its length. */
  #grace (): number {
    const now = performance.now()
    return now - this.#refused < lockTiming.graceMs * 2 ? now : now + lockTiming.graceMs
  }

  /**
   * PENDING, then EXCLUSIVE: `false` while another realm still reads. No new reader starts meanwhile, so one that is
   * in the middle of a statement is given a moment, whatever `timeout` says: a statement is many file calls here.
   */
  exclude (graceMs = lockTiming.graceMs): boolean {
    const before = this.#read() ?? unseen()
    if (!before.pending) this.#write({ ...before, pending: true, writer: this.#join().name })
    const until = Math.min(this.#grace(), performance.now() + graceMs)
    for (let attempt = 1; this.#readElsewhere(); attempt++) {
      if (performance.now() >= until) { this.#refused = performance.now(); return false }
      pause(Math.min(attempt, 10))
    }
    return true
  }

  /** Lets readers in again, for a writer that keeps the mutex. */
  admit (): void {
    this.#write({ ...(this.#read() ?? unseen()), pending: false })
  }

  /** The shared lock for the realm that keeps every other out, before it lets them in. */
  hold (): void {
    this.#active = true
    this.#keepBeating()
    if (!this.#beat()) throw takenOver()
  }

  /** The other realms' marks, reading or not. */
  #otherMarks (): string[] {
    const own = this.#join().mark.entry
    return this.#files.list(this.#folder).filter((entry) => isMark(entry) && entry !== own)
  }

  hasCompany (): boolean { return this.#otherMarks().length > 0 }

  /** Whether other realms had the database open at the last `exclude`. */
  get company (): boolean { return this.#company }

  /**
   * Whether no other realm has the database open. One that only looks idle for long counts: a thread that sleeps does not
   * write its mark, and comes back to the files it knew. Only one known to have ended does not.
   */
  alone (): boolean {
    return this.#otherMarks().every((entry) => hasEnded(realmOf(nameOf(entry)), entry.startsWith('p-')) && this.#clearIfDead(nameOf(entry)))
  }

  #readElsewhere (): boolean {
    const names = this.#otherMarks()
    this.#company = names.length > 0
    for (const [name, handle] of this.#others) {
      if (!names.includes(name)) { this.#others.delete(name); handle.close() }
    }
    return names.some((name) => this.#reads(name) && !this.#clearIfDead(nameOf(name)))
  }

  #reads (entry: string): boolean {
    const path = `${this.#folder}/${entry}`
    if (entry.startsWith('p-')) {
      if (!this.#seenAlive.has(realmOf(entry.slice(2)))) this.#probe(realmOf(entry.slice(2)))
      return this.#files.modified(`${path}/1`) !== undefined
    }
    let handle = this.#others.get(entry)
    try {
      if (handle === undefined) {
        handle = this.#files.open(path, 'read', true)
        this.#others.set(entry, handle)
        // Seen alive now, so that its death shows before its mark is stale.
        this.#probe(realmOf(entry.slice(2)))
      }
      // A mark just made is empty for a moment, and counts as reading.
      return handle.read(0, 1)[0] !== 0
    } catch (error) {
      if (isGone(error)) return false // It left while we looked.
      throw error
    }
  }

  unreserve (): void {
    if (!this.#writing) return
    // A folder taken from this realm is another's now, and is left alone.
    const kept = this.#mine !== undefined && this.verify()
    this.#writing = false
    this.#keepBeating()
    if (!kept) return
    this.#owed = true
    const state = this.#read() ?? unseen()
    // What this realm knows of the files includes what it wrote.
    this.#clean = state.sequence
    this.#write({ ...state, reserved: false, pending: false, writer: '' })
    this.#give()
  }

  /** Whether another realm holds RESERVED or more. */
  reservedElsewhere (): boolean {
    let state = this.#read()
    for (let attempt = 1; state === undefined && attempt < 10; attempt++) {
      pause(attempt)
      state = this.#read()
    }
    const writer = state === undefined ? this.#writer() : state.reserved ? state.writer : undefined
    if (writer === undefined || writer === '' || writer === this.#mine?.name) return false
    return !this.#clearIfDead(writer)
  }

  /**
   * False when the lock was taken from this realm, which only one silent for `staleMs` can be: what it read
   * may be stale, so it must write nothing.
   */
  verify (): boolean {
    if (this.#mine === undefined) return false
    if (!this.#silent()) return true
    if (!this.#beat()) return false
    if (!this.#writing || this.#writer() === this.#mine.name) return true
    this.#drop()
    return false
  }

  /** The time after which a call made now must not be carried out: this realm's lock may be another's by then. */
  get deadline (): number {
    return this.#beatenAt + lockTiming.staleMs * 0.75
  }

  // ---- the dead ------------------------------------------------------------

  /** Runs `call`, which acts on what was just read of another realm, refused when it would be carried out much later. */
  #soon (call: () => void): void {
    carriedOutBefore(Date.now() + lockTiming.staleMs / 4, call)
  }

  /** Whether `name`, not this one, is dead: a mark nobody writes again, whatever else its realm has open. If so what it held is cleared. */
  #clearIfDead (name: string): boolean {
    try {
      return this.#clearDead(name)
    } catch (error) {
      // A call the host did not carry out leaves it as it was: held, for now, and tried again.
      if (isUnanswered(error)) return false
      throw error
    }
  }

  #clearDead (name: string): boolean {
    if (name === this.#mine?.name) return false
    const its = this.#marksOf((other) => realmOf(other) === realmOf(name))
    const isStale = ([, written]: [string, number]): boolean => Date.now() - written > lockTiming.staleMs
    const own = its.filter(([entry]) => nameOf(entry) === name)
    // Known to have ended before this realm's program began: nobody has to wait for its mark to grow old.
    const ended = hasEnded(realmOf(name), own.some(([entry]) => entry.startsWith('p-')))
    if (ended) pause(lastCallsLeft())
    else if (!own.every(isStale)) {
      this.#probe(realmOf(name))
      return false
    }
    if (!this.#clear((other) => other === name, own)) return false
    // What its realm left before goes too, or a mark of each would be read at every commit.
    for (const [entry, written] of its) if (nameOf(entry) !== name && nameOf(entry) !== this.#mine?.name && (ended || isStale([entry, written]))) this.#clearMark(entry, written)
    return true
  }

  /** The marks of the names `whose` answers for, with when each was written. */
  #marksOf (whose: (name: string) => boolean): Array<[string, number]> {
    return this.#files.list(this.#folder).filter((entry) => isMark(entry) && whose(nameOf(entry))).flatMap((entry) => {
      const written = this.#files.modified(`${this.#folder}/${entry}`)
      return written === undefined ? [] : [[entry, written] as [string, number]]
    })
  }

  /** Clears what is dead: its marks, whose times were read before, and then the mutex. */
  #clear (whose: (name: string) => boolean, its: ReadonlyArray<[string, number]>): boolean {
    return its.every(([entry, written]) => this.#clearMark(entry, written)) && this.#clearMutexOf(whose)
  }

  #clearMark (entry: string, written: number): boolean {
    const path = `${this.#folder}/${entry}`
    const dead = entry.endsWith(DEAD) ? path : `${path}${DEAD}`
    try {
      if (dead !== path) this.#soon(() => { this.#files.rename(path, dead) })
      // Written since: it woke up before its mark was moved, and may still act on what it read. Moved, it counts as a mark until it is stale again.
      if (this.#files.modified(dead) !== written) return false
      if (entry.startsWith('p-')) this.#files.removeFolder(dead)
      else this.#files.remove(dead)
      return true
    } catch (error) {
      // Another realm is clearing it: what became of it shows at the next look.
      if (isGone(error)) return false
      throw error
    }
  }

  /** Frees the writers' mutex of a dead holder, one caller at a time, so that one that comes late cannot undo the next writer's. */
  #clearMutexOf (whose: (name: string) => boolean): boolean {
    const held = (): boolean => { const writer = this.#writer(); return writer !== undefined && whose(writer) }
    if (!held()) return true
    const clearing = `${this.#folder}/c`
    const from = Date.now()
    if (!this.#files.makeFolder(clearing)) {
      // One that died while clearing.
      const made = this.#files.modified(clearing)
      if (made !== undefined && Date.now() - made > lockTiming.staleMs) {
        try { this.#files.removeFolder(clearing) } catch { /* another removed it */ }
      }
      return false
    }
    try {
      if (!held()) return true
      // This realm was stopped in between: its own turn may have been cleared.
      if (Math.abs(Date.now() - from) > lockTiming.staleMs / 4) return false
      const gone = `${this.#folder}/x-${randomHex(8)}`
      this.#soon(() => { this.#files.rename(`${this.#folder}/w`, gone) })
      try { this.#files.removeFolder(gone) } catch { /* it goes with the folder */ }
      return true
    } finally {
      try { this.#files.removeFolder(clearing) } catch { /* taken for stale */ }
    }
  }

  /**
   * A holder whose Web Lock was once seen held, and is free now, has died. One never seen held may belong to
   * another lock manager, and only its mark's age judges it. The answer arrives on a later turn of the event
   * loop. Shared, so that two realms looking at once do not take each other for the holder.
   */
  #probe (realm: string): void {
    const locks = webLocks()
    if (locks === undefined || realm === ownRealm() || this.#probing.has(realm)) return
    this.#probing.add(realm)
    void locks.request(holderLock(realm), { mode: 'shared', ifAvailable: true }, (lock) => {
      this.#probing.delete(realm)
      if (lock === null) this.#seenAlive.add(realm)
      else if (this.#seenAlive.delete(realm)) {
        // The last call the dead one made may still be on its way.
        const timer = setTimeout(() => {
          if (this.#mine === undefined) return
          try {
            const itsOwn = (name: string): boolean => realmOf(name) === realm
            const its = this.#marksOf(itsOwn)
            // A dead page's helper may still be writing what the page posted, until the time those writes carry.
            if (its.some(([entry]) => entry.startsWith('p-'))) return
            this.#clear(itsOwn, its)
          } catch { /* no file calls left here */ }
        }, LAST_CALL_MS)
        ;(timer as unknown as { unref?: () => void }).unref?.()
      }
    }).catch(() => { this.#probing.delete(realm) })
  }

  // ---- the end -------------------------------------------------------------

  /** The last connection of this realm closed: its mark goes, and the folder with it when no other realm is there. */
  leave (): void {
    const mine = this.#mine
    if (mine === undefined) return
    this.unreserve()
    this.unshare()
    // Cleared for dead: nothing of it is here.
    if (this.#mine === undefined || !this.#marked()) { this.#drop(); return }
    let last = false
    if (this.#takeOver()) {
      // PENDING while looking: a realm joining now is either seen, or finds this and comes back.
      this.#write({ ...(this.#read() ?? unseen()), reserved: false, pending: true, writer: mine.name })
      // Marks of realms that ended without leaving go too, every one: the folder would stay for good, and each is read at every commit.
      last = this.#files.list(this.#folder).filter((entry) => isMark(entry) && entry !== mine.mark.entry && !this.#clearIfDead(nameOf(entry))).length === 0
      if (!last) {
        this.#write({ ...(this.#read() ?? unseen()), reserved: false, pending: false, writer: '' })
        // One refused for coming late was not carried out, and nobody would give the mutex back after this.
        try { this.#give() } catch { this.#give() }
      }
    }
    const token = this.#token
    if (last && !this.verify()) last = false
    const before = this.deadline
    this.#drop()
    if (!last) {
      const entry = `${this.#folder}/${mine.mark.entry}`
      if (token) this.#files.removeFolder(`${this.#folder}/n-${mine.name}`)
      if (this.#files.byPath === true) this.#files.removeFolder(entry)
      else this.#files.remove(entry)
      return
    }
    // Moved away in one call, so nothing can be made inside it while it is removed.
    const gone = `${this.#folder}-gone-${randomHex(8)}`
    carriedOutBefore(before, () => { this.#files.rename(this.#folder, gone) })
    this.#files.removeFolder(gone)
  }
}
