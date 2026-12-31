// One change to the link store at a time, across the page, its threads, forked children and other tabs. orivon.fs has no
// lock and no exchange of two files, but its `rename` is atomic and has one winner, so the store's folder holds one token
// file: `lock/free` while nobody changes the store, `lock/held-<holder>-<n>` while somebody does. Taking is a rename of the
// free name to the holder's own, giving back is a rename back, and taking over from a holder that died is a rename of its
// name, which one waiter wins. README.md's Design notes, "The link store", has the whole of it.
//
// The token's content is the store's state: a number that goes up with each change, and the last changes. A holder writes
// what it is about to do before it does it, so the state is public the moment the token is free again and whoever takes over
// from a dead holder knows what was half done. A realm that wants to know whether what it holds in memory is still true
// reads the free token: the same number says yes, a missing one says that a change is being made now.
//
// A change is written once, as a generator of steps (`Steps`), and runs under two drivers: `runBlocking` where the realm has
// a synchronous channel, so the whole of it is one uninterrupted stretch of this thread, and `runAsking` where it has none.

import { isLasting, isLimit, LIMIT_RETRY_DELAYS_MS, retryLimited, storeQueue } from '../limit-retry.js'
import { orivonIfAny } from '../orivon-global.js'
import { CALL_BY, LATE, STORE_CHANGE, type StoreChanger } from '../worker/sync-channel.js'
import { fsError } from './errors.js'
import { announceStore, madeElsewhere, onStore, servedBy } from './notices.js'
import { arrived } from './outside.js'
import { isExists, isMissing, storeFs, writeAll, writeAllSync, type LinkEntry, type StoreFs } from './link-store.js'
import { ownBytes } from './own-bytes.js'
import { LINK_DIR } from './store-keys.js'
import { spin } from './sync-agent.js'
import { retriedSync, sleepSync, syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import { onWindows } from './host-system.js'
import { isHeld, waitAfter } from './while-held.js'

/** The lock's folder as the store's own listing shows it: a store that has one keeps a state. */
export const LOCK_NAME = 'lock'
const LOCK_DIR = `${LINK_DIR}/${LOCK_NAME}`
const FREE_NAME = 'free'
const FREE = `${LOCK_DIR}/${FREE_NAME}`
const HELD = 'held-'

/** The waits, in ms, and how many looks. Tests shorten them. */
export const linkTiming = {
  /** A holder that has not been seen to do anything for this long is dead. */
  stale: 3000,
  /** A holder that has not proven for this long that the token is still its own proves it before its next call. */
  prove: 1000,
  /** How often a waiter looks at who holds the token; it asks for the token itself more often. */
  look: 250,
  /** The longest a call waits for a token that nobody is seen to have: one that goes from holder to holder is waited for. */
  wait: 30_000,
  /** How long a reader waits for a change in progress before it queues for the token itself, which ends a dead holder's. */
  readerWait: 300,
  /** How long a realm goes on holding the token after a change a program asked for: its next one is then made without taking it. */
  linger: 50,
  /** The longest it does so while it makes one change after the other. */
  lease: 500,
  /** The looks that must have found the same holder, so a waiter that slept (a suspended laptop) does not take a live one for dead. */
  looks: 8
}
/** `linger` for a link of which the rest is left for later, where the token is to be given back. */
const LATE_LINGER_MS = 10
/** The changes the state keeps: a realm further behind reads the entries again. */
const LOG_LENGTH = 64
/** The entries of a finished rename that may stay in the state. */
const LISTED = 16

/** One entry file made or written over, or (`target` null) removed. */
export interface Change {
  readonly name: string
  readonly path: string
  readonly target: string | null
  readonly hard?: string
  readonly soft?: boolean
}

/** What a holder wrote it is doing, for whoever takes over from it. */
export interface Doing {
  readonly op: 'link' | 'rename' | 'check'
  /** The names it makes or removes, and the groups of names (by id) it touches: what they are is read off their files. */
  readonly keys: readonly string[]
  readonly groups: readonly string[]
  /** `link`: the file whose bytes move to the hidden one. `rename`: the two paths, and the entries it changes. */
  readonly from?: string
  readonly to?: string
  readonly changes?: readonly Change[]
  /** `link`: the new name is made and nothing else yet: whoever goes on with the store makes the rest (link-changes.ts, `completing`). */
  readonly late?: true
  /** When that began: an empty file at the new name that is older is somebody else's. */
  readonly at?: number
  /** Files of the store's folder that keep room on the disk for its entries; without them the entries are written already. */
  readonly spares?: readonly string[]
}

export interface State {
  /** A new one says the history starts here: every entry is read again. */
  readonly gen: string
  readonly seq: number
  /** The site has made a hard link, now or once: its realms ask before they trust what they hold. */
  readonly hard: boolean
  readonly log: ReadonlyArray<readonly [number, Change]>
  /** The holder that wrote this, and what it was about to do. */
  readonly by?: string
  readonly doing?: Doing
}

export const newId = (): string => [...globalThis.crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

// `end` repeats `seq` as the last thing written, so a content read while it is being written is not taken for a state.
function encodeState (state: State): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ version: 1, ...state, end: state.seq }))
}

function decodeState (bytes: Uint8Array): State | undefined {
  try {
    const { version, gen, seq, hard, log, by, doing, end } = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, any>
    if (version !== 1 || typeof gen !== 'string' || typeof seq !== 'number' || end !== seq || !Array.isArray(log)) return undefined
    return { gen, seq, hard: hard === true, log, ...(typeof by === 'string' ? { by } : {}), ...(typeof doing === 'object' && doing !== null ? { doing } : {}) }
  } catch {
    return undefined
  }
}

/** What the token's file grows by. */
const STATE_ROOM = 4096
const roomFor = (data: Uint8Array): number => Math.ceil(data.length / STATE_ROOM) * STATE_ROOM

const firstState = (hard = false): State => ({ gen: newId(), seq: 0, hard, log: [] })

// ---- Steps and their two drivers --------------------------------------------------------------------------------------

export type AsyncFs = StoreFs

/** One call of orivon.fs, as each driver makes it. */
export interface Step {
  readonly block: (fs: SyncOrivonFs) => unknown
  readonly ask: (fs: AsyncFs) => Promise<unknown>
  /** Made once: a refusal of the limiter is its maker's to answer, not the driver's. */
  readonly once?: true
  /** The first step on a file of the app's, before which nothing is done: where Windows refuses it for an open file, who asked for the change waits, without the token. */
  readonly atOnce?: boolean
  /** Part of proving that the token is still held, so it is not itself held back for that proof. */
  readonly proof?: true
}

export type Steps<T> = Generator<Step, T, unknown>

export function * statOf (path: string): Steps<FileStat | undefined> {
  try {
    return (yield { block: (fs) => fs.stat(path), ask: async (fs) => await fs.stat(path) }) as FileStat
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** `statOf` of each, asked together. */
export function * statsOf (paths: readonly string[]): Steps<ReadonlyArray<FileStat | undefined>> {
  return (yield lookingAt(paths, [])) as ReadonlyArray<FileStat | undefined>
}

/** Looks at each of `paths` as `statsOf` does, with `files` written beside. */
export function lookingAt (paths: readonly string[], files: ReadonlyArray<readonly [string, Uint8Array]>): Step {
  const absent = (error: unknown): undefined => { if (!isMissing(error)) throw error }
  return {
    block: (fs) => {
      for (const [path, data] of files) fs.writeFile(path, data)
      return paths.map((path) => { try { return fs.stat(path) } catch (error) { return absent(error) } })
    },
    ask: async (fs) => (await allOf([...paths.map(async (path) => await fs.stat(path).catch(absent)), ...files.map(async ([path, data]) => { await fs.writeFile(path, data) })])).slice(0, paths.length)
  }
}

export function * readBytes (path: string): Steps<Uint8Array> {
  return (yield { block: (fs) => fs.readFile(path), ask: async (fs) => await fs.readFile(path) }) as Uint8Array
}

export function * writeBytes (path: string, data: Uint8Array): Steps<void> {
  yield { block: (fs) => { fs.writeFile(path, data) }, ask: async (fs) => { await fs.writeFile(path, data) } }
}

/** Each is waited for, also where another fails: what follows a failure takes them back. */
async function allOf (asked: ReadonlyArray<Promise<unknown> | undefined>): Promise<unknown[]> {
  return (await Promise.allSettled(asked)).map((one) => { if (one.status === 'rejected') throw one.reason; return one.value })
}

/** `data` with spaces after it, which an entry is read past, up to `length`. */
function padded (data: Uint8Array, length: number): Uint8Array {
  const whole = new Uint8Array(Math.max(length, data.length)).fill(32)
  whole.set(data)
  return whole
}

/**
 * Writes `data` over what the file at `path` holds, with spaces after it up to `least` bytes or what the file has: one that was emptied first would give its room back
 * to a full disk, where anybody may take it. A file that is not there is made. Answers its length.
 */
async function writeOver (fs: AsyncFs, path: string, data: Uint8Array, least = 0): Promise<number> {
  let handle: FileHandle
  try {
    handle = await fs.open(path, 'r+')
  } catch (error) {
    if (!isMissing(error)) throw error
    await fs.writeFile(path, padded(data, least))
    return Math.max(data.length, least)
  }
  try {
    const whole = padded(data, Math.max(least, (await handle.stat()).size))
    await writeAll(handle, whole)
    return whole.length
  } finally {
    await closed(handle)
  }
}

/** Writes each of `files`, `[a spare, the name it is to have, the bytes]`, whole before it has its name; in no order. */
export function * placeEach (files: ReadonlyArray<readonly [string, string, Uint8Array]>): Steps<void> {
  yield {
    block: (fs) => { for (const [own, path, data] of files) { fs.writeFile(own, data); fs.rename(own, path) } },
    ask: async (fs) => { await allOf(files.map(async ([own, path, data]) => { await writeOver(fs, own, data); await fs.rename(own, path) })) }
  }
}

/** `discard` of each, in no order. */
export function * discardEach (paths: readonly string[]): Steps<void> {
  const absent = (error: unknown): void => { if (!isMissing(error)) throw error }
  yield {
    block: (fs) => { for (const path of paths) try { fs.rm(path) } catch (error) { absent(error) } },
    ask: async (fs) => { await Promise.all(paths.map(async (path) => { await fs.rm(path).catch(absent) })) }
  }
}

export function * listFolder (path: string): Steps<readonly string[]> {
  return (yield { block: (fs) => fs.readdir(path), ask: async (fs) => await fs.readdir(path) }) as readonly string[]
}

export function * moveFile (from: string, to: string, atOnce = false): Steps<void> {
  yield { atOnce, block: (fs) => { fs.rename(from, to) }, ask: async (fs) => { await fs.rename(from, to) } }
}

export function * makeFolder (path: string): Steps<void> {
  yield { block: (fs) => { fs.mkdir(path, { recursive: true }) }, ask: async (fs) => { await fs.mkdir(path, { recursive: true }) } }
}

export function * removeFile (path: string, recursive = false, atOnce = false): Steps<void> {
  const options = recursive ? { recursive } : undefined
  yield { atOnce, block: (fs) => { fs.rm(path, options) }, ask: async (fs) => { await fs.rm(path, options) } }
}

/** `removeFile` of what may be gone already. */
export function * discard (path: string, recursive = false): Steps<void> {
  try {
    yield * removeFile(path, recursive)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

/**
 * Makes `path` holding `data` where nothing is, and says whether it did. The page's synchronous channel has no exclusive
 * create, so there it looks and then writes: everyone who makes a name through the store holds the token, and only a plain
 * write by another realm in between the two calls would be written over.
 */
export function * makeFile (path: string, data: Uint8Array = new Uint8Array(0)): Steps<boolean> {
  try {
    return (yield { block: (fs) => makeBlocking(fs, path, data), ask: async (fs) => await makeAsking(fs, path, data) }) as boolean
  } catch (error) {
    if (isExists(error)) return false
    throw error
  }
}

function makeBlocking (fs: SyncOrivonFs, path: string, data: Uint8Array): boolean {
  if (fs.open === undefined) {
    try {
      fs.stat(path)
      return false
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    fs.writeFile(path, data)
    return true
  }
  const handle = fs.open(path, 'wx')
  try {
    writeAllSync(handle, data)
  } finally {
    handle.close()
  }
  return true
}

export async function makeAsking (fs: AsyncFs, path: string, data: Uint8Array): Promise<boolean> {
  const handle = await fs.open(path, 'wx')
  try {
    await writeAll(handle, data)
  } finally {
    await closed(handle)
  }
  return true
}

/** Closes a file all of which is written: nobody waits for that but Windows, which moves no open file. */
async function closed (handle: FileHandle): Promise<void> {
  const closing = handle.close()
  if (onWindows()) await closing
  else closing.catch(() => {})
}

export function runBlocking<T> (fs: SyncOrivonFs, steps: Steps<T>): T {
  let next = steps.next()
  while (next.done !== true) {
    const step = next.value
    let value: unknown
    try {
      value = step.once === true ? step.block(fs) : retriedSync(() => step.block(fs))
    } catch (error) {
      next = steps.throw(error)
      continue
    }
    next = steps.next(value)
  }
  return next.value
}

export async function runAsking<T> (steps: Steps<T>): Promise<T> {
  let next = steps.next()
  while (next.done !== true) {
    const step = next.value
    let value: unknown
    try {
      const ask = async (): Promise<unknown> => await step.ask(storeFs())
      value = await storeQueue(step.once === true ? ask : async () => await retryLimited(ask))
    } catch (error) {
      next = steps.throw(error)
      continue
    }
    next = steps.next(value)
  }
  return next.value
}

function pauseStep (ms: number): Step {
  return { once: true, block: () => { pauseSync(ms) }, ask: async () => { await new Promise((resolve) => setTimeout(resolve, ms)) } }
}

/** `steps`, made again for a second at most while Windows refuses them for a file somebody else has open. */
function * pastHeld<T> (steps: () => Steps<T>): Steps<T> {
  for (let tried = 0; ; tried += 1) {
    try {
      return yield * steps()
    } catch (error) {
      const wait = isHeld(error) ? waitAfter(tried) : undefined
      if (wait === undefined) throw error
      yield pauseStep(wait)
    }
  }
}

// ---- The token --------------------------------------------------------------------------------------------------------

/** The failures of a holder whose token was taken over: it was thought dead. */
const takenOver = new WeakSet<Error>()

function deposed (): Error {
  const error = fsError('EBUSY', 'resource busy or locked (another tab or thread took over the change to the link store)', 'open', LINK_DIR)
  takenOver.add(error)
  return error
}

/** The token while this realm holds it. */
export class Hold {
  /** What the token said when it was taken, then what this holder wrote. */
  state: State = firstState()
  /** The holder it was taken over from, when that one died. */
  readonly from: string | undefined
  /** The changes written so far: a body that had written none when the token was taken over did nothing, and runs again. */
  plans = 0
  /** When it was taken, by the clock every realm of the machine shares. */
  readonly taken = Date.now()
  /** When the change that is being made began. */
  began = this.taken
  /** Whether what is left of the change being made may wait: its realm goes on holding the token. */
  mayWait = false
  /** The link that is made but for what may wait, as `Doing` says it. */
  late: Doing | undefined
  /** Whether another holder has the token by now, or is to have it. */
  over = false
  private readonly id = newId()
  private turn = 0
  private proven = 0
  private left = false
  /** The token's file, open, where it is held for more than one change: its content is then one write. */
  private file: FileHandle | undefined
  private length = 0
  /** Whether its calls write a file over where it is: a blocking channel's write files whole. */
  inPlace = true
  /** Files that keep room on the disk for the entries of a link that is left for later. */
  spares: readonly string[] = []
  /** The last write of the state, on its way with nobody waiting for it; and whether the file lacks what `state` says. */
  private sending: Promise<void> | undefined
  private unsent = false

  constructor (from: string | undefined) { this.from = from }

  get path (): string { return `${LOCK_DIR}/${HELD}${this.id}-${String(this.turn)}` }

  /** `at` is when the rename that proved it was asked for, not when it was answered. */
  prove (at: number): void { this.proven = at }

  /** Whether the token was the holder's own a moment ago, so that a call made now is made before anyone may take it over. */
  get sureUntil (): number { return this.proven + linkTiming.prove }
  get sure (): boolean { return Date.now() < this.sureUntil }

  /** Whether the dead holder this was taken from had written what it was doing: one that had not had changed nothing. */
  halfDone (): Doing | undefined {
    const { by, doing } = this.state
    return by !== undefined && this.from?.startsWith(`${HELD}${by}-`) === true ? doing : undefined
  }

  /** Gives the token the holder's next name: that fails when somebody has taken it over. */
  * again (): Steps<void> {
    const before = this.path
    let asked = 0
    this.turn += 1
    const after = this.path
    try {
      yield * pastHeld(function * () {
        asked = Date.now()
        yield { proof: true, block: (fs) => { fs.rename(before, after) }, ask: async (fs) => { await fs.rename(before, after) } }
      })
    } catch (error) {
      if (!isMissing(error)) {
        // It has the name it had.
        this.turn -= 1
        throw error
      }
      this.over = true
      throw deposed()
    }
    this.prove(asked)
  }

  /** Puts the state in the token's file. `sent` is called as soon as the write has left, where it is one call; else once it is there. */
  private async put (fs: AsyncFs, data: Uint8Array, sent: () => void = () => {}): Promise<void> {
    await this.sending
    // Windows gives an open file no other name.
    if (!this.mayWait || onWindows()) {
      // By the name the token has when the call is made: a proof on the way there gives it another.
      this.length = await writeOver(fs, this.path, data, roomFor(data))
    } else {
      this.file ??= await fs.open(this.path, 'r+')
      // Spaces after it cover what a longer one left.
      const whole = padded(data, Math.max(this.length, roomFor(data)))
      this.length = whole.length
      const writing = this.file.write({ position: 0, data: ownBytes(whole) })
      sent()
      const wrote = await writing
      if (wrote < whole.length) await writeAll(this.file, whole)
    }
    this.unsent = false
    sent()
  }

  /** `put`, blocking. A write still on its way would land over this one: the file it goes to is then nobody's any more. */
  private putBlocking (fs: SyncOrivonFs, data: Uint8Array): void {
    if (this.sending === undefined) fs.writeFile(this.path, data)
    else {
      const own = `${LINK_DIR}/t${newId()}`
      fs.writeFile(own, data)
      fs.rename(own, this.path)
      this.letGo()
      this.sending = undefined
    }
    this.length = data.length
    this.unsent = false
  }

  /**
   * `beside` is asked for at the same time, for what does not wait for the state to be there; what it answers is the answer. `behind` asks for what may only be
   * done after the state is written, right behind that write on the way the calls take in order: it may be called more than once.
   */
  * write (state: State, beside?: Step, behind?: (fs: AsyncFs) => void): Steps<unknown> {
    const data = encodeState(state)
    return yield {
      block: (fs) => { this.unsent = true; this.putBlocking(fs, data); this.state = state; return beside?.block(fs) },
      ask: async (fs) => {
        // Until it is there nobody knows what the file holds.
        this.unsent = true
        const [, other] = await allOf([this.put(fs, data, behind === undefined ? undefined : () => { behind(fs) }).then(() => { this.state = state }), beside?.ask(fs)])
        return other
      }
    }
  }

  private planned (changes: readonly Change[], hard: boolean, doing: Doing): State {
    const log: Array<readonly [number, Change]> = [...this.state.log]
    let { seq } = this.state
    for (const change of changes) log.push([seq += 1, change])
    return { gen: this.state.gen, seq, hard: this.state.hard || hard, log: log.slice(-LOG_LENGTH), by: this.id, doing }
  }

  /** Writes the state with `changes` made, before any of them is: `doing` says what the steps that follow are. */
  * plan (changes: readonly Change[], hard: boolean, doing: Doing, beside?: Step, behind?: (fs: AsyncFs) => void): Steps<unknown> {
    const answer = yield * this.write(this.planned(changes, hard, doing), beside, behind)
    this.plans += 1
    return answer
  }

  /**
   * As `plan`, for changes that are made, where the state before says so to whoever takes the token over: the write is sent, and waited for
   * by the next one or by what gives the token back.
   */
  * note (changes: readonly Change[], doing: Doing): Steps<void> {
    this.state = this.planned(changes, false, doing)
    this.plans += 1
    this.unsent = true
    const data = encodeState(this.state)
    yield {
      block: (fs) => { this.putBlocking(fs, data) },
      ask: async (fs) => {
        const sending = this.put(fs, data).catch(() => { this.unsent = true })
        // Where the file is found by its name it has to keep that until the write is done.
        if (this.file === undefined) await sending
        else {
          this.sending = sending
          void sending.finally(() => { if (this.sending === sending) this.sending = undefined })
        }
      }
    }
  }

  /** The token's file holds the state. */
  * settled (): Steps<void> {
    if (this.sending !== undefined) yield { block: (fs) => { this.putBlocking(fs, encodeState(this.state)) }, ask: async () => { await this.sending } }
    if (this.unsent) yield * this.write(this.state)
  }

  /** The history starts again here: what the entries say was put right by hand, so every realm reads them again. */
  * restart (): Steps<void> {
    yield * this.write({ gen: newId(), seq: this.state.seq + 1, hard: true, log: [] })
  }

  /** A rename of a folder with many links in it does not leave its list of them in the state, which every realm reads. */
  * forgetDoing (): Steps<void> {
    if ((this.state.doing?.changes?.length ?? 0) <= LISTED) return
    const { doing: _done, by: _by, ...rest } = this.state
    yield * this.write(rest)
  }

  /** The token is not given back: whoever finds it takes this holder for dead and finishes what it was doing. */
  abandon (): void { this.left = true; this.over = true }

  /** The token's file is not written through this holder any more. */
  letGo (): void {
    this.file?.close().catch(() => {})
    this.file = undefined
  }

  * release (): Steps<void> {
    if (!this.left && !this.over && (this.unsent || this.sending !== undefined)) {
      // Not written whole, it is left as a dead holder's: whoever finds it goes by what it says was being done.
      try {
        if (this.sure) yield * this.settled()
        else this.left = true
      } catch { this.left = true }
    }
    this.letGo()
    if (this.left) return
    try {
      yield * pastHeld(() => moveFile(this.path, FREE))
    } catch {
      // What the holder came to stands. Taken over already, or to be: its token is a dead holder's, whose changes are whole.
    }
  }

  * read (): Steps<boolean> {
    const bytes = (yield { block: (fs) => fs.readFile(this.path), ask: async (fs) => await fs.readFile(this.path) }) as Uint8Array
    this.length = bytes.length
    const state = decodeState(bytes)
    if (state !== undefined) this.state = state
    return state !== undefined
  }
}

/** What a call answers instead of being made when the holder is no longer sure of the token. */
const UNSURE = Object.assign(new Error('the token has to be proven again'), { code: LATE })

/** `run`, whose calls the realm that serves this one refuses once the holder is not sure of the token any more. */
function inTime<T> (hold: Hold, run: () => T): T {
  if (!hold.sure) throw UNSURE
  const callBy = (orivonIfAny() as { [CALL_BY]?: (by: number, run: () => T) => T } | undefined)?.[CALL_BY]
  return callBy === undefined ? run() : callBy(hold.sureUntil, run)
}

/**
 * One call of a holder, made only while it is sure of the token. A call that waited (for its turn in the realm's queue, or
 * because the limiter refused it) could otherwise be made after somebody took the token over.
 */
function * held (hold: Hold, step: Step): Steps<unknown> {
  if (step.proof === true) return yield step
  const inHand = function * (): Steps<unknown> {
    return yield {
      once: true,
      block: (fs) => inTime(hold, () => step.block(fs)),
      ask: async (fs) => await inTime(hold, async () => await step.ask(fs))
    }
  }
  for (let refusals = 0; ;) {
    try {
      return yield * (step.atOnce === true ? inHand() : pastHeld(inHand))
    } catch (error) {
      if ((error as { code?: unknown }).code === LATE) {
        yield * hold.again()
        continue
      }
      const wait = LIMIT_RETRY_DELAYS_MS[refusals]
      // A full disk has the same code, and stays full however long it is asked.
      if (!isLimit(error) || isLasting(error) || wait === undefined) throw error
      refusals += 1
      yield pauseStep(wait)
    }
  }
}

/** `steps`, each of its calls made as `held` makes it. */
function * holding<T> (hold: Hold, steps: Steps<T>): Steps<T> {
  let next = steps.next()
  while (next.done !== true) {
    let value: unknown
    try {
      value = yield * held(hold, next.value)
    } catch (error) {
      next = steps.throw(error)
      continue
    }
    next = steps.next(value)
  }
  return next.value
}

/** What one call has seen of the token while it waited. */
interface Wait {
  /** When it began to wait, or last saw a token that somebody has or may take. */
  started: number
  readonly began: number
  looked: number
  holder: string | undefined
  since: number
  looks: number
}

const newWait = (): Wait => ({ started: Date.now(), began: Date.now(), looked: 0, holder: undefined, since: 0, looks: 0 })

let folderSeen = false

/** The lock's folder is there: the listing of the store showed it. */
export function lockIsThere (): void { folderSeen = true }

/** Makes the lock's folder with its token in it, whole, under another name, and gives it its own: one realm's stays. `hard`: as `State` says. */
function * setUp (hard = false): Steps<void> {
  const made = `${LINK_DIR}/t${newId()}`
  yield * makeFolder(made)
  yield * writeBytes(`${made}/${FREE_NAME}`, encodeState(firstState(hard)))
  try {
    yield * moveFile(made, LOCK_DIR)
  } catch (error) {
    yield * discard(made, true)
    if ((yield * statOf(LOCK_DIR)) === undefined) throw error
  }
}

/**
 * Makes the token anew in a folder that has none, as one copied while the token went from a name to the next. The folder is moved away first,
 * which one realm wins, and goes back where it had a token after all. What was being done is not known: every entry is read again.
 */
function * tokenAnew (): Steps<void> {
  const aside = `${LINK_DIR}/t${newId()}`
  yield * moveFile(LOCK_DIR, aside)
  const had = (yield * listFolder(aside)).some((name) => name === FREE_NAME || name.startsWith(HELD))
  // Where it fails another realm has made one, or the next look finds no folder.
  try { yield * (had ? moveFile(aside, LOCK_DIR) : setUp(true)) } catch {}
  yield * discard(aside, true)
}

/** The names the token has that is a dead holder's, none where the folder has no token, or `undefined` while there is one to wait for. */
function * deadHolder (wait: Wait): Steps<readonly string[] | undefined> {
  const now = Date.now()
  if (now - (wait.looked === 0 && folderSeen ? wait.began : wait.looked) < linkTiming.look) return undefined
  wait.looked = now
  let names: readonly string[]
  try {
    names = yield * listFolder(LOCK_DIR)
  } catch (error) {
    if (!isMissing(error)) throw error
    yield * setUp()
    return undefined
  } finally {
    folderSeen = true
  }
  const free = names.includes(FREE_NAME)
  const found = free ? [] : names.filter((name) => name.startsWith(HELD)).sort()
  const holder = found.join(' ')
  if (holder !== '' || free) wait.started = Date.now()
  if (free || holder !== wait.holder) {
    wait.holder = free ? undefined : holder
    wait.since = now
    wait.looks = 1
    return undefined
  }
  wait.looks += 1
  return now - wait.since >= linkTiming.stale && wait.looks >= linkTiming.looks ? found : undefined
}

/**
 * Of the names a dead holder's token has, the token's own and the others. There is one, unless a holder that was taken
 * over wrote its state once more under the name it had: that file is the older history, and nobody's token.
 */
function * tokenOf (names: readonly string[]): Steps<string | undefined> {
  if (names.length === 1) return names[0]
  let newest: { readonly name: string, readonly seq: number } | undefined
  for (const name of names) {
    try {
      const seq = decodeState(yield * readBytes(`${LOCK_DIR}/${name}`))?.seq ?? -1
      if (newest === undefined || seq > newest.seq) newest = { name, seq }
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }
  return newest?.name
}

/** One try: `undefined` when somebody else holds the token, else what `body` came to. The token is given back, unless `keeps` takes it. */
function * attempt<T> (wait: Wait, body: (hold: Hold) => Steps<T>, keeps: (hold: Hold) => boolean = () => false): Steps<{ readonly value: T } | undefined> {
  let hold = new Hold(undefined)
  let asked = Date.now()
  let others: readonly string[] = []
  try {
    yield * moveFile(FREE, hold.path)
  } catch (error) {
    // Windows refuses to rename a file another process has open: it is asked again, as a held token is.
    if (isHeld(error)) return undefined
    if (!isMissing(error)) throw error
    const names = yield * deadHolder(wait)
    if (names === undefined) return undefined
    const dead = yield * tokenOf(names)
    if (dead === undefined && names.length > 0) return undefined
    try {
      if (dead === undefined) { yield * tokenAnew(); return undefined }
      hold = new Hold(dead)
      asked = Date.now()
      yield * moveFile(`${LOCK_DIR}/${dead}`, hold.path)
    } catch (lost) {
      if (isMissing(lost) || isHeld(lost)) return undefined
      throw lost
    }
    others = names.filter((name) => name !== dead)
  }
  folderSeen = true
  hold.prove(asked)
  let whole = false
  try {
    const value = yield * holding(hold, started(hold, others, body))
    whole = true
    return { value }
  } catch (error) {
    if (error === NOT_TAKEN) return undefined
    throw error
  } finally {
    if (!whole || !keeps(hold)) yield * hold.release()
  }
}

/** Another realm has the token after all. Of two renames of one file at the same moment Windows can grant both, the later one taking the file from the name the first gave it. */
const NOT_TAKEN = new Error('the token went to another realm as it was taken')

function * started<T> (hold: Hold, others: readonly string[], body: (hold: Hold) => Steps<T>): Steps<T> {
  let readable: boolean
  try {
    readable = yield * hold.read()
  } catch (error) {
    throw isMissing(error) ? NOT_TAKEN : error
  }
  for (const name of others) yield * discard(`${LOCK_DIR}/${name}`)
  // A state that cannot be read was being written by a holder that died before it changed anything.
  if (!readable) yield * hold.restart()
  if (hold.from !== undefined) {
    try {
      yield * recover(hold)
    } catch (error) {
      hold.abandon()
      throw error
    }
  }
  return yield * body(hold)
}

/** Finishes or undoes what a dead holder was doing, before anything else is done with the token taken over from it: link-changes.ts's. */
// eslint-disable-next-line require-yield -- replaced when link-changes.ts loads
let recover: (hold: Hold) => Steps<void> = function * () {}

export function recoverWith (steps: (hold: Hold) => Steps<void>): void { recover = steps }

/** Makes what a link left for later: link-changes.ts's. */
// eslint-disable-next-line require-yield -- replaced when link-changes.ts loads
let complete: (hold: Hold) => Steps<void> = function * () {}

export function completeWith (steps: (hold: Hold) => Steps<void>): void { complete = steps }

const pauseAfter = (tries: number): number => Math.min(40, 1 + tries * 2) * (0.5 + Math.random())

function assertPatience (wait: Wait): void {
  if (Date.now() - wait.started > linkTiming.wait) throw fsError('EBUSY', 'resource busy or locked (the link store is being changed by another tab or thread)', 'open', LINK_DIR)
}

/** The changes of this realm that wait for the token together: one taking of it serves them all, in order. */
interface Queued {
  readonly body: (hold: Hold) => Steps<void>
  /** Whether the realm goes on holding the token for a moment after it (`linkTiming.linger`). */
  readonly lingers: boolean
  readonly fail: (error: unknown) => void
}
const queued: Queued[] = []
let draining = false
/** How many changes one taking serves before the others get their turn. */
const BATCH = 32

function * serve (hold: Hold, batch: readonly Queued[]): Steps<void> {
  for (const { body, lingers } of batch) {
    hold.began = Date.now()
    hold.mayWait = lingers
    hold.inPlace = trySyncFs() === undefined
    yield * body(hold)
  }
}

/**
 * The token, between two changes of a program: the next one is made without taking it, and a name that goes again at once (a file is made under a name of
 * its own, linked to the one it is to have, and the first removed) is never written out. This realm's own looks go through it, another's says that it waits.
 */
let kept: Hold | undefined
let ending: ReturnType<typeof setTimeout> | undefined
/** Another realm said that it waits for the token. */
let wanted = false

/** A change is half made by calls that answer later: a blocking one begun now, with a channel that has just come up, may not go on with its token. */
let halfMade = false

async function drive<T> (steps: () => Steps<T>): Promise<T> {
  const twin = trySyncFs()
  try {
    halfMade = twin === undefined
    return twin === undefined ? await runAsking(steps()) : runBlocking(twin, steps())
  } finally {
    halfMade = false
    // The blocking twin is not the fs a host gave the store (link-store.ts): what that remembers is told.
    if (twin !== undefined) madeElsewhere()
  }
}

/** Gives back the token, whole. */
function * ended (hold: Hold): Steps<void> {
  try {
    yield * holding(hold, finishing(hold))
  } finally {
    const { spares } = hold
    yield * hold.release()
    // Another holder that goes on with what this one did may use them.
    if (!hold.over && spares.length > 0) try { yield * discardEach(spares.map((name) => `${LINK_DIR}/${name}`)) } catch { /* only their room is lost */ }
  }
}

function * finishing (hold: Hold): Steps<void> {
  yield * complete(hold)
  yield * hold.settled()
}

const unfinished = (error: unknown): void => { console.error('orivon shim: a hard link could not be made whole', error) }

/** Keeps the token for the next change of a program, or gives it back where somebody waits for it. */
function lingerOn (): void {
  if (kept === undefined) return
  const over = wanted || Date.now() - kept.taken > linkTiming.lease
  // A link whose rest was left for later is most often undone by the next call: to write it out first is ten calls for nothing, longer than whoever waits now waits.
  ending = setTimeout(() => { void giveBack() }, !over ? linkTiming.linger : kept.late === undefined ? 0 : LATE_LINGER_MS)
  ;(ending as { unref?: () => void }).unref?.()
}

async function giveBack (): Promise<void> {
  if (kept === undefined || draining) return
  draining = true
  const hold = kept
  kept = undefined
  wanted = false
  await drive(() => ended(hold)).catch(unfinished)
  draining = false
  if (queued.length > 0) startDrain()
}

function giveBackSync (twin: SyncOrivonFs): void {
  // Half a change is left with the token, as a dead holder's: whoever takes it over makes it whole.
  if (kept === undefined || halfMade) return
  const hold = kept
  kept = undefined
  clearTimeout(ending)
  try { runBlocking(twin, ended(hold)) } catch (error) { unfinished(error) }
}

onStore((change) => {
  if (change.kind !== 'wanted') return
  wanted = true
  if (kept === undefined || draining) return
  clearTimeout(ending)
  lingerOn()
})

// A page that goes gives the token back: the next one would take it for a dead holder's, and wait for that.
;(globalThis as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', () => {
  const twin = kept === undefined ? undefined : trySyncFs()
  if (twin !== undefined) giveBackSync(twin)
})

async function takenFor (batch: readonly Queued[]): Promise<void> {
  clearTimeout(ending)
  if (kept !== undefined) {
    const hold = kept
    await drive(() => holding(hold, serve(hold, batch)))
    if (hold.over) { hold.letGo(); kept = undefined }
    return
  }
  const wait = newWait()
  const lingers = batch.some((one) => one.lingers)
  for (let tries = 0; ; tries += 1) {
    const done = await drive(() => attempt(wait, (hold) => serve(hold, batch), (hold) => {
      if (lingers && !hold.over) kept = hold
      return kept === hold
    }))
    if (done !== undefined) return
    if (tries === 0) announceStore({ kind: 'wanted' })
    assertPatience(wait)
    await new Promise((resolve) => setTimeout(resolve, pauseAfter(tries)))
  }
}

async function drain (): Promise<void> {
  await Promise.resolve()
  while (queued.length > 0) {
    const batch = queued.splice(0, BATCH)
    // What a body came to is its own caller's already; a token that could not be taken fails them all.
    await takenFor(batch).catch((error: unknown) => { for (const { fail } of batch) fail(error) })
    if (queued.length > 0 && kept !== undefined && (wanted || Date.now() - kept.taken > linkTiming.lease)) {
      const hold = kept
      kept = undefined
      wanted = false
      await drive(() => ended(hold)).catch(unfinished)
    }
  }
  draining = false
  lingerOn()
}

function startDrain (): void {
  if (draining) return
  draining = true
  void drain()
}

/**
 * Runs `body` holding the token, waiting for it without blocking the thread. Where the realm has a synchronous channel the
 * change is one uninterrupted stretch of this thread, so no other call of it meets the store half changed. `lingers`: another may follow at once.
 */
export async function changing<T> (body: (hold: Hold) => Steps<T>, lingers = false): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const mine: Queued = {
      body: function * (hold) {
        const before = hold.plans
        try {
          resolve(yield * body(hold))
        } catch (error) {
          if (takenOver.has(error as Error) && hold.plans === before) queued.push(mine)
          else reject(error as Error)
        }
      },
      lingers,
      fail: reject
    }
    queued.push(mine)
    startDrain()
  })
}

/** Waits `ms` on a thread that may block, and spins on one that may not. */
function pauseSync (ms: number): void {
  if (!sleepSync(ms)) spin(ms)
}

/** `changing`, blocking. */
export function changingSync<T> (api: string, body: (hold: Hold) => Steps<T>): T {
  const twin = syncFs(api)
  if (kept !== undefined && !halfMade) {
    const hold = kept
    const before = hold.plans
    hold.began = Date.now()
    hold.mayWait = false
    try {
      return runBlocking(twin, holding(hold, body(hold)))
    } catch (error) {
      if (!takenOver.has(error as Error) || hold.plans !== before) throw error
    } finally {
      if (hold.over) { hold.letGo(); kept = undefined }
    }
  }
  const wait = newWait()
  for (let tries = 0; ; tries += 1) {
    let holding: Hold | undefined
    try {
      const done = runBlocking(twin, attempt(wait, (hold) => { holding = hold; return body(hold) }))
      if (done !== undefined) return done.value
    } catch (error) {
      if (!takenOver.has(error as Error) || (holding as Hold | undefined)?.plans !== 0) throw error
    }
    assertPatience(wait)
    pauseSync(pauseAfter(tries))
  }
}

// ---- Asking whether the store changed ---------------------------------------------------------------------------------

/** The state as the free token says it, or `undefined` while a change is being made. */
function * peek (): Steps<State | undefined> {
  try {
    return decodeState(yield * readBytes(FREE))
  } catch (error) {
    if (isMissing(error) || isHeld(error)) return undefined
    throw error
  }
}

/** A change that only looks at the state. */
export function looking (): (hold: Hold) => Steps<State> {
  return function * (hold) {
    yield * complete(hold)
    return hold.state
  }
}

/** What a change came to, and the state it left. */
export interface Answer<T = unknown> {
  readonly outcome: T
  readonly state: State
  /** The realm that made it (notices.ts). */
  readonly realm?: string
}

/** A change as it is asked of another realm: its name in link-changes.ts and its arguments. */
export type AnyOrder = readonly [string, ...unknown[]]

const changer = (): StoreChanger | undefined => (orivonIfAny() as { [STORE_CHANGE]?: StoreChanger } | undefined)?.[STORE_CHANGE]

/** `look`, for a realm that waits for the state after a change in progress. */
const LOOK: AnyOrder = ['looking']

/**
 * The realm that serves this Worker may have changed files for it, by calls this one did not see, also where it failed. What it changed is told by who
 * asked for it, with the answer (link-changes.ts).
 */
function changedThere (order: AnyOrder, answer: Answer | undefined): void {
  if (order[0] === LOOK[0]) return
  if (answer !== undefined) return
  madeElsewhere()
  arrived()
}

/** Has the realm that serves this Worker make the change; `undefined` where this realm makes its own. */
export async function changingThere (order: AnyOrder): Promise<Answer | undefined> {
  const there = changer()
  if (there === undefined) return undefined
  let answer: Answer | undefined
  try {
    answer = await there.ask(order) as Answer | undefined
  } finally {
    changedThere(order, answer)
  }
  if (answer?.realm !== undefined) servedBy(answer.realm)
  return answer
}

export function changingThereSync (order: AnyOrder): Answer | undefined {
  const block = changer()?.block
  if (block === undefined) return undefined
  let answer: Answer | undefined
  try {
    answer = block(order) as Answer | undefined
  } finally {
    changedThere(order, answer)
  }
  return answer
}

/** The state the realm that serves this Worker has just answered with: as good as one that is asked for now. */
export function stateIs (state: State): void {
  storeFs().hold?.(FREE, encodeState({ ...state, log: [] }))
}

/** The state now, in one read; while a change is being made, what it is once it is done. */
export async function stateNow (): Promise<State> {
  if (kept !== undefined) return await changing(looking())
  if (changer() !== undefined) {
    // The realm that serves this Worker may hold the token itself, and then knows.
    const held = storeFs().held?.(FREE)
    const known = held === undefined ? undefined : decodeState(held)
    if (known !== undefined) return known
    const there = await changingThere(LOOK)
    if (there !== undefined) {
      stateIs(there.state)
      return there.state
    }
  }
  const started = Date.now()
  for (let tries = 0; ; tries += 1) {
    const state = await runAsking(peek())
    if (state !== undefined) return state
    if (tries === 0) announceStore({ kind: 'wanted' })
    if (Date.now() - started > linkTiming.readerWait) return (await changingThere(LOOK))?.state ?? await changing(looking())
    await new Promise((resolve) => setTimeout(resolve, pauseAfter(tries)))
  }
}

export function stateNowSync (twin: SyncOrivonFs): State {
  if (kept !== undefined) return changingSync('fs', looking())
  const there = changingThereSync(LOOK)
  if (there !== undefined) return there.state
  const started = Date.now()
  for (let tries = 0; ; tries += 1) {
    const state = runBlocking(twin, peek())
    if (state !== undefined) return state
    if (tries === 0) announceStore({ kind: 'wanted' })
    if (Date.now() - started > linkTiming.readerWait) return changingThereSync(LOOK)?.state ?? changingSync('fs', looking())
    pauseSync(pauseAfter(tries))
  }
}

export const linkOfChange = (change: Change): Omit<LinkEntry, 'path'> | undefined => change.target === null
  ? undefined
  : { target: change.target, ...(change.hard === undefined ? {} : { hard: change.hard, ...(change.soft === true ? { soft: true } : {}) }) }
