// SQLite's lock states between realms (threads, forked children), kept in the
// folder `<database>.lock`:
//
// - `s-<holder>.<n>`, one per realm that has the database open: one byte, 1
//   while that realm holds a shared lock.
// - `state`: whether a writer holds RESERVED, whether it is PENDING, a number
//   each writer moves, the writer's name, and a number moved when the database
//   was replaced by another file.
// - `w`: the writers' mutex, made by `mkdir` without `recursive`.
// - `c`: the mutex of whoever clears a dead writer, so that one that comes late
//   cannot undo the next writer's.
//
// A reader writes its byte and then reads `state`; a writer writes PENDING and
// then reads every reader's byte. The files are served one call at a time, so
// one of the two sees the other. Both work through handles held open, so a
// statement that reads costs no call that names a path.
//
// A holder is taken for dead when its mark was not written for `staleMs`, or
// sooner when its Web Lock was seen held and then came free.

import type { SqliteFile, SqliteFiles } from './files.js'
import { lockTiming } from './lock-timing.js'

const STATE_SIZE = 32
const RESERVED = 0
const PENDING = 1
const SEQUENCE = 2
const WRITER = 6
const REPLACED = 30

const holderName = (id: string): string => `orivon-sqlite-holder:${id}`
const holderOf = (mark: string): string => mark.slice(2, mark.indexOf('.'))

function randomHex (bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

interface Locks {
  request (name: string, callback: (lock: unknown) => unknown): Promise<unknown>
  request (name: string, options: { mode: 'shared', ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>
}

const webLocks = (): Locks | undefined => (globalThis as unknown as { navigator?: { locks?: Locks } }).navigator?.locks ?? undefined

let self: string | undefined
let marks = 0

/** This realm's holder name. Its Web Lock is held until the realm ends, so another realm can see that it did. */
function holderId (): string {
  if (self === undefined) {
    self = randomHex(12)
    void webLocks()?.request(holderName(self), async () => await new Promise(() => {}))?.catch(() => {})
  }
  return self
}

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

interface Mine { readonly name: string, readonly mark: SqliteFile, readonly state: SqliteFile }

export class FolderLock {
  readonly #files: SqliteFiles
  readonly #folder: string
  /** This realm's files in the folder, once joined: its mark and `state`, held open. */
  #mine: Mine | undefined
  /** The other realms' marks, held open by the writer that reads them. */
  readonly #others = new Map<string, SqliteFile>()
  #active = false
  #writing = false
  #beaten = 0
  #clean: number | undefined
  /** The state's count of replaced files, as this realm last saw it. */
  #generation: number | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  readonly #seenAlive = new Set<string>()
  readonly #probing = new Set<string>()

  constructor (files: SqliteFiles, database: string) {
    this.#files = files
    this.#folder = `${database}.lock`
  }

  /** Makes this realm's mark. A folder being removed by its last user is waited for by coming back later. */
  #join (): Mine {
    if (this.#mine !== undefined) return this.#mine
    hookExit()
    const name = `s-${holderId()}.${String(++marks)}`
    const path = `${this.#folder}/${name}`
    for (let attempt = 0; ; attempt++) {
      try {
        this.#files.makeFolder(this.#folder)
        this.#files.touch(path)
        const mark = this.#files.open(path, 'readwrite')
        mark.write(0, new Uint8Array(1))
        const state = this.#files.open(`${this.#folder}/state`, 'create')
        // The folder may have been moved away and made again between two of these calls.
        if (this.#files.modified(path) === undefined) {
          mark.close()
          state.close()
          if (attempt < 3) continue
          throw Object.assign(new Error(`the lock folder ${this.#folder} keeps being removed`), { code: 'EBUSY' })
        }
        this.#mine = { name, mark, state }
        this.#beaten = performance.now()
        joined.add(this)
        return this.#mine
      } catch (error) {
        // The folder was moved away between two of these calls.
        if (attempt >= 3 || (error as { code?: string }).code !== 'ENOENT') throw error
      }
    }
  }

  #read (): State {
    const bytes = new Uint8Array(STATE_SIZE)
    // A page writes its files whole, so one may be met emptied and not yet written: it is read again. A new one stays empty.
    const state = this.#join().state
    let found = state.read(0, STATE_SIZE)
    for (let attempt = 0; found.length === 0 && attempt < 3; attempt++) found = state.read(0, STATE_SIZE)
    bytes.set(found)
    return {
      reserved: bytes[RESERVED] === 1,
      pending: bytes[PENDING] === 1,
      sequence: new DataView(bytes.buffer).getUint32(SEQUENCE),
      writer: new TextDecoder().decode(bytes.subarray(WRITER, WRITER + 24)).replaceAll('\0', ''),
      replaced: new DataView(bytes.buffer).getUint16(REPLACED)
    }
  }

  #write (state: State): void {
    const bytes = new Uint8Array(STATE_SIZE)
    bytes[RESERVED] = state.reserved ? 1 : 0
    bytes[PENDING] = state.pending ? 1 : 0
    new DataView(bytes.buffer).setUint32(SEQUENCE, state.sequence)
    bytes.set(new TextEncoder().encode(state.writer), WRITER)
    new DataView(bytes.buffer).setUint16(REPLACED, state.replaced)
    this.#join().state.write(0, bytes)
  }

  #beat (): void {
    this.#mine?.mark.write(0, new Uint8Array([this.#active ? 1 : 0]))
    this.#beaten = performance.now()
  }

  /** Whether this realm's mark is still in the folder: one taken for dead had it removed. */
  #marked (): boolean {
    return this.#mine !== undefined && this.#files.modified(`${this.#folder}/${this.#mine.name}`) !== undefined
  }

  /** While a lock is held on an idle event loop, a timer keeps the beat; a busy one beats from its file calls. */
  #keepBeating (): void {
    const held = this.#active || this.#writing
    if (held && this.#timer === undefined) {
      this.#timer = setInterval(() => { try { this.#beat() } catch { /* the file calls are gone */ } }, Math.max(lockTiming.staleMs / 4, 1))
      ;(this.#timer as unknown as { unref?: () => void }).unref?.()
    } else if (!held) {
      clearInterval(this.#timer)
      this.#timer = undefined
    }
  }

  /**
   * Takes the shared lock. `false` is SQLITE_BUSY: a writer is PENDING. Otherwise whether a writer may have
   * changed the files since this realm last held it.
   */
  share (): false | { readonly changed: boolean, readonly replaced: boolean } {
    // A realm silent for long may have been cleared: its mark must be one a writer can find.
    if (this.#mine !== undefined && performance.now() - this.#beaten > lockTiming.staleMs / 4 && !this.#marked()) this.#drop()
    this.#join()
    this.#active = true
    this.#beat()
    let state = this.#read()
    if (state.pending && this.#clearIfDead(state.writer)) state = this.#read()
    if (state.pending) {
      this.unshare()
      // The folder may be one its last user is removing: then these handles are of no use any more.
      if (!this.#marked()) this.#drop()
      return false
    }
    this.#keepBeating()
    if (state.writer !== '' && state.writer !== self && !this.#seenAlive.has(state.writer)) this.#probe(state.writer)
    const clean = state.writer === '' ? state.sequence : undefined
    const changed = clean === undefined || clean !== this.#clean
    this.#clean = clean
    const replaced = this.#generation !== undefined && this.#generation !== state.replaced
    this.#generation = state.replaced
    return { changed, replaced }
  }

  /** Says the database is now another file, for a realm that holds EXCLUSIVE and replaced it. */
  replaced (): void {
    const state = this.#read()
    this.#write({ ...state, replaced: (state.replaced + 1) & 0xffff })
  }

  unshare (): void {
    if (!this.#active) return
    this.#active = false
    this.#beat()
    this.#keepBeating()
  }

  /** Takes the writers' mutex, saying RESERVED unless this is a recovery, which SQLite does without it. */
  reserve (reserved: boolean): boolean {
    this.#join()
    if (!this.#files.makeFolder(`${this.#folder}/w`)) {
      if (!this.#clearIfDead(this.#read().writer) || !this.#files.makeFolder(`${this.#folder}/w`)) return false
    }
    this.#writing = true
    const before = this.#read()
    this.#write({ ...before, reserved, pending: false, sequence: (before.sequence + 1) >>> 0, writer: holderId() })
    this.#keepBeating()
    return true
  }

  /** PENDING, then EXCLUSIVE: `false` while another realm still reads. No new reader starts meanwhile. */
  exclude (): boolean {
    this.#write({ ...this.#read(), pending: true })
    const own = this.#join().name
    const names = this.#files.list(this.#folder).filter((name) => name.startsWith('s-') && name !== own)
    for (const [name, handle] of this.#others) {
      if (!names.includes(name)) { this.#others.delete(name); handle.close() }
    }
    for (const name of names) {
      let handle = this.#others.get(name)
      if (handle === undefined) {
        try {
          handle = this.#files.open(`${this.#folder}/${name}`, 'read')
        } catch {
          continue // It left while we looked.
        }
        this.#others.set(name, handle)
        // Seen alive now, so that its death shows before its mark is stale.
        this.#probe(holderOf(name))
      }
      // A mark met emptied, as a page's write leaves it for a moment, counts as reading.
      if (handle.read(0, 1)[0] !== 0 && !this.#clearIfDead(holderOf(name))) return false
    }
    return true
  }

  unreserve (): void {
    if (!this.#writing) return
    this.#writing = false
    this.#keepBeating()
    // A folder taken from this realm is another's now, and is left alone.
    const state = this.#read()
    if (state.writer !== self) return
    // What this realm knows of the files includes what it wrote.
    this.#clean = state.sequence
    this.#write({ ...state, reserved: false, pending: false, writer: '' })
    this.#files.removeFolder(`${this.#folder}/w`)
  }

  /** Whether another realm holds RESERVED or more. */
  reservedElsewhere (): boolean {
    const state = this.#read()
    if (!state.reserved || state.writer === self) return false
    return !this.#clearIfDead(state.writer)
  }

  /**
   * False when the lock was taken from this realm, which only one silent for `staleMs` can be: what it read
   * may be stale, so it must write nothing.
   */
  verify (): boolean {
    if (performance.now() - this.#beaten <= lockTiming.staleMs / 4) return true
    this.#beat()
    return this.#marked() && (!this.#writing || this.#read().writer === self)
  }

  /** Whether `holder`, another realm, is dead; if so what it held is cleared. */
  #clearIfDead (holder: string): boolean {
    if (holder === self) return false
    if (holder === '') {
      // A writer that died between making the mutex and naming itself: only its age tells.
      const made = this.#files.modified(`${this.#folder}/w`)
      if (made === undefined || Date.now() - made <= lockTiming.staleMs) return false
      return this.#clearWriter('')
    }
    const its = this.#marksOf(holder)
    const alive = its.some((name) => {
      const written = this.#files.modified(`${this.#folder}/${name}`)
      return written !== undefined && Date.now() - written <= lockTiming.staleMs
    })
    if (!alive) return this.#clear(holder, its)
    this.#probe(holder)
    return false
  }

  #marksOf (holder: string): string[] {
    return this.#files.list(this.#folder).filter((name) => name.startsWith(`s-${holder}.`))
  }

  #clear (holder: string, its: readonly string[]): boolean {
    for (const name of its) {
      try { this.#files.remove(`${this.#folder}/${name}`) } catch { /* another cleared it */ }
    }
    return this.#read().writer !== holder || this.#clearWriter(holder)
  }

  /** Frees the writers' mutex of a dead `writer`, one caller at a time; false while another is at it. */
  #clearWriter (writer: string): boolean {
    const clearing = `${this.#folder}/c`
    if (!this.#files.makeFolder(clearing)) {
      // One that died while clearing.
      const made = this.#files.modified(clearing)
      if (made !== undefined && Date.now() - made > lockTiming.staleMs) {
        try { this.#files.removeFolder(clearing) } catch { /* another removed it */ }
      }
      return false
    }
    try {
      const state = this.#read()
      // Another writer has the mutex by now.
      if (state.writer !== writer) return writer !== ''
      this.#write({ ...state, reserved: false, pending: false, sequence: (state.sequence + 1) >>> 0, writer: '' })
      try { this.#files.removeFolder(`${this.#folder}/w`) } catch { /* it had not got that far */ }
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
  #probe (holder: string): void {
    const locks = webLocks()
    if (locks === undefined || this.#probing.has(holder)) return
    this.#probing.add(holder)
    void locks.request(holderName(holder), { mode: 'shared', ifAvailable: true }, (lock) => {
      this.#probing.delete(holder)
      if (lock === null) this.#seenAlive.add(holder)
      else if (this.#seenAlive.delete(holder) && this.#mine !== undefined) {
        try { this.#clear(holder, this.#marksOf(holder)) } catch { /* no file calls left here */ }
      }
    }).catch(() => { this.#probing.delete(holder) })
  }

  /** Closes the handles, without touching the folder. */
  #drop (): void {
    const mine = this.#mine
    if (mine === undefined) return
    this.#mine = undefined
    this.#clean = undefined
    joined.delete(this)
    for (const handle of [mine.mark, mine.state, ...this.#others.values()]) {
      try { handle.close() } catch { /* already gone */ }
    }
    this.#others.clear()
  }

  /** The last connection of this realm closed: its mark goes, and the folder with it when no other realm is there. */
  leave (): void {
    const mine = this.#mine
    if (mine === undefined) return
    this.unreserve()
    this.unshare()
    let last = false
    if (this.#files.makeFolder(`${this.#folder}/w`)) {
      // PENDING while looking: a realm joining now is either seen, or finds this and comes back.
      this.#write({ ...this.#read(), reserved: false, pending: true, writer: holderId() })
      // Marks of realms that ended without leaving go too, or the folder would stay for good.
      last = this.#files.list(this.#folder).every((name) => !name.startsWith('s-') || name === mine.name || this.#clearIfDead(holderOf(name)))
      if (!last) {
        this.#write({ ...this.#read(), reserved: false, pending: false, writer: '' })
        this.#files.removeFolder(`${this.#folder}/w`)
      }
    }
    this.#drop()
    if (!last) {
      this.#files.remove(`${this.#folder}/${mine.name}`)
      return
    }
    // Moved away in one call, so nothing can be made inside it while it is removed.
    const gone = `${this.#folder}-gone-${randomHex(8)}`
    this.#files.rename(this.#folder, gone)
    this.#files.removeFolder(gone)
  }
}
