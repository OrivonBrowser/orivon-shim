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

import { isLimit, LIMIT_RETRY_DELAYS_MS, retryLimited, storeQueue } from '../limit-retry.js'
import { orivonIfAny } from '../orivon-global.js'
import { CALL_BY, LATE, STORE_CHANGE, type StoreChanger } from '../worker/sync-channel.js'
import { fsError } from './errors.js'
import { madeElsewhere } from './notices.js'
import { isExists, isMissing, storeFs, writeAll, writeAllSync, type LinkEntry, type StoreFs } from './link-store.js'
import { LINK_DIR } from './store-keys.js'
import { spin } from './sync-agent.js'
import { retriedSync, sleepSync, syncFs, trySyncFs, type SyncOrivonFs } from './sync-orivon.js'
import type { FileStat } from '../../contracts/handles.js'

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
  /** The longest a call waits for the token, other holders coming and going. */
  wait: 30_000,
  /** How long a reader waits for a change in progress before it queues for the token itself, which ends a dead holder's. */
  readerWait: 300,
  /** The looks that must have found the same holder, so a waiter that slept (a suspended laptop) does not take a live one for dead. */
  looks: 8
}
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

const firstState = (): State => ({ gen: newId(), seq: 0, hard: false, log: [] })

// ---- Steps and their two drivers --------------------------------------------------------------------------------------

type AsyncFs = StoreFs

/** One call of orivon.fs, as each driver makes it. */
export interface Step {
  readonly block: (fs: SyncOrivonFs) => unknown
  readonly ask: (fs: AsyncFs) => Promise<unknown>
  /** Made once: a refusal of the limiter is its maker's to answer, not the driver's. */
  readonly once?: true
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

export function * readBytes (path: string): Steps<Uint8Array> {
  return (yield { block: (fs) => fs.readFile(path), ask: async (fs) => await fs.readFile(path) }) as Uint8Array
}

export function * writeBytes (path: string, data: Uint8Array): Steps<void> {
  yield { block: (fs) => { fs.writeFile(path, data) }, ask: async (fs) => { await fs.writeFile(path, data) } }
}

export function * listFolder (path: string): Steps<readonly string[]> {
  return (yield { block: (fs) => fs.readdir(path), ask: async (fs) => await fs.readdir(path) }) as readonly string[]
}

export function * moveFile (from: string, to: string): Steps<void> {
  yield { block: (fs) => { fs.rename(from, to) }, ask: async (fs) => { await fs.rename(from, to) } }
}

export function * makeFolder (path: string): Steps<void> {
  yield { block: (fs) => { fs.mkdir(path, { recursive: true }) }, ask: async (fs) => { await fs.mkdir(path, { recursive: true }) } }
}

export function * removeFile (path: string, recursive = false): Steps<void> {
  const options = recursive ? { recursive } : undefined
  yield { block: (fs) => { fs.rm(path, options) }, ask: async (fs) => { await fs.rm(path, options) } }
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

async function makeAsking (fs: AsyncFs, path: string, data: Uint8Array): Promise<boolean> {
  const handle = await fs.open(path, 'wx')
  try {
    await writeAll(handle, data)
  } finally {
    await handle.close()
  }
  return true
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
  private readonly id = newId()
  private turn = 0
  private proven = 0
  private left = false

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
    const [before, asked] = [this.path, Date.now()]
    this.turn += 1
    const after = this.path
    try {
      yield { proof: true, block: (fs) => { fs.rename(before, after) }, ask: async (fs) => { await fs.rename(before, after) } }
    } catch (error) {
      throw isMissing(error) ? deposed() : error
    }
    this.prove(asked)
  }

  // By the name the token has when the call is made: a proof on the way there gives it another.
  private * write (state: State): Steps<void> {
    this.state = state
    const data = encodeState(state)
    yield { block: (fs) => { fs.writeFile(this.path, data) }, ask: async (fs) => { await fs.writeFile(this.path, data) } }
  }

  /** Writes the state with `changes` made, before any of them is: `doing` says what the steps that follow are. */
  * plan (changes: readonly Change[], hard: boolean, doing: Doing): Steps<void> {
    const log: Array<readonly [number, Change]> = [...this.state.log]
    let { seq } = this.state
    for (const change of changes) log.push([seq += 1, change])
    yield * this.write({ gen: this.state.gen, seq, hard: this.state.hard || hard, log: log.slice(-LOG_LENGTH), by: this.id, doing })
    this.plans += 1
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
  abandon (): void { this.left = true }

  * release (): Steps<void> {
    if (this.left) return
    try {
      yield * moveFile(this.path, FREE)
    } catch {
      // What the holder came to stands. Taken over already, or to be: its token is a dead holder's, whose changes are whole.
    }
  }

  * read (): Steps<boolean> {
    const state = decodeState((yield { block: (fs) => fs.readFile(this.path), ask: async (fs) => await fs.readFile(this.path) }) as Uint8Array)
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
  for (let refusals = 0; ;) {
    try {
      return yield {
        once: true,
        block: (fs) => inTime(hold, () => step.block(fs)),
        ask: async (fs) => await inTime(hold, async () => await step.ask(fs))
      }
    } catch (error) {
      if ((error as { code?: unknown }).code === LATE) {
        yield * hold.again()
        continue
      }
      const wait = LIMIT_RETRY_DELAYS_MS[refusals]
      if (!isLimit(error) || wait === undefined) throw error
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
  readonly started: number
  looked: number
  holder: string | undefined
  since: number
  looks: number
}

const newWait = (): Wait => ({ started: Date.now(), looked: 0, holder: undefined, since: 0, looks: 0 })

let folderSeen = false

/** The lock's folder is there: the listing of the store showed it. */
export function lockIsThere (): void { folderSeen = true }

/** Makes the lock's folder with its token in it, whole, under another name, and gives it its own: one realm's stays. */
function * setUp (): Steps<void> {
  const made = `${LINK_DIR}/t${newId()}`
  yield * makeFolder(made)
  yield * writeBytes(`${made}/${FREE_NAME}`, encodeState(firstState()))
  try {
    yield * moveFile(made, LOCK_DIR)
  } catch (error) {
    yield * discard(made, true)
    if ((yield * statOf(LOCK_DIR)) === undefined) throw error
  }
}

/** The names the token has that is a dead holder's, or `undefined` while there is one to wait for. */
function * deadHolder (wait: Wait): Steps<readonly string[] | undefined> {
  const now = Date.now()
  if (now - (wait.looked === 0 && folderSeen ? wait.started : wait.looked) < linkTiming.look) return undefined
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
  const found = names.includes(FREE_NAME) ? [] : names.filter((name) => name.startsWith(HELD)).sort()
  const holder = found.join(' ')
  if (holder === '' || holder !== wait.holder) {
    wait.holder = holder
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

/** Windows refuses to rename or open a file another process has open in its own way: it is asked again, as a held token is. */
const isInUse = (error: unknown): boolean => ['EBUSY', 'EPERM', 'EACCES'].includes(String((error as { platformCode?: unknown }).platformCode))

/** One try: `undefined` when somebody else holds the token, else what `body` came to. */
function * attempt<T> (wait: Wait, body: (hold: Hold) => Steps<T>): Steps<{ readonly value: T } | undefined> {
  let hold = new Hold(undefined)
  let asked = Date.now()
  let others: readonly string[] = []
  try {
    yield * moveFile(FREE, hold.path)
  } catch (error) {
    if (isInUse(error)) return undefined
    if (!isMissing(error)) throw error
    const names = yield * deadHolder(wait)
    const dead = names === undefined ? undefined : yield * tokenOf(names)
    if (names === undefined || dead === undefined) return undefined
    hold = new Hold(dead)
    asked = Date.now()
    try {
      yield * moveFile(`${LOCK_DIR}/${dead}`, hold.path)
    } catch (lost) {
      if (isMissing(lost)) return undefined
      throw lost
    }
    others = names.filter((name) => name !== dead)
  }
  folderSeen = true
  hold.prove(asked)
  try {
    return { value: yield * holding(hold, started(hold, others, body)) }
  } catch (error) {
    if (error === NOT_TAKEN) return undefined
    throw error
  } finally {
    yield * hold.release()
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

const pauseAfter = (tries: number): number => Math.min(40, 1 + tries * 2) * (0.5 + Math.random())

function assertPatience (wait: Wait): void {
  if (Date.now() - wait.started > linkTiming.wait) throw fsError('EBUSY', 'resource busy or locked (the link store is being changed by another tab or thread)', 'open', LINK_DIR)
}

/** The changes of this realm that wait for the token together: one taking of it serves them all, in order. */
interface Queued {
  readonly body: (hold: Hold) => Steps<void>
  readonly fail: (error: unknown) => void
}
const queued: Queued[] = []
let draining = false
/** How many changes one taking serves before the others get their turn. */
const BATCH = 32

function * serve (hold: Hold, batch: readonly Queued[]): Steps<void> {
  for (const { body } of batch) yield * body(hold)
}

async function takenFor (batch: readonly Queued[]): Promise<void> {
  const wait = newWait()
  for (let tries = 0; ; tries += 1) {
    const twin = trySyncFs()
    const steps = attempt(wait, (hold) => serve(hold, batch))
    const done = twin === undefined ? await runAsking(steps) : runBlocking(twin, steps)
    // The blocking twin is not the fs a host gave the store (link-store.ts): what that remembers is told.
    if (twin !== undefined) madeElsewhere()
    if (done !== undefined) return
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
  }
  draining = false
}

/**
 * Runs `body` holding the token, waiting for it without blocking the thread. Where the realm has a synchronous channel the
 * change is one uninterrupted stretch of this thread, so no other call of it meets the store half changed.
 */
export async function changing<T> (body: (hold: Hold) => Steps<T>): Promise<T> {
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
      fail: reject
    }
    queued.push(mine)
    if (draining) return
    draining = true
    void drain()
  })
}

/** Waits `ms` on a thread that may block, and spins on one that may not. */
function pauseSync (ms: number): void {
  if (!sleepSync(ms)) spin(ms)
}

/** `changing`, blocking. */
export function changingSync<T> (api: string, body: (hold: Hold) => Steps<T>): T {
  const twin = syncFs(api)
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
    if (isMissing(error) || isInUse(error)) return undefined
    throw error
  }
}

/** A change that only looks at the state. */
export function looking (): (hold: Hold) => Steps<State> {
  // eslint-disable-next-line require-yield -- it asks for nothing
  return function * (hold) { return hold.state }
}

/** What a change came to, and the state it left. */
export interface Answer<T = unknown> {
  readonly outcome: T
  readonly state: State
}

/** A change as it is asked of another realm: its name in link-changes.ts and its arguments. */
export type AnyOrder = readonly [string, ...unknown[]]

const changer = (): StoreChanger | undefined => (orivonIfAny() as { [STORE_CHANGE]?: StoreChanger } | undefined)?.[STORE_CHANGE]

/** `look`, for a realm that waits for the state after a change in progress. */
const LOOK: AnyOrder = ['looking']

/** The realm that serves this Worker may have changed files for it, by calls this one did not see, also where it failed. */
function changedThere (order: AnyOrder): void {
  if (order[0] !== LOOK[0]) madeElsewhere()
}

/** Has the realm that serves this Worker make the change; `undefined` where this realm makes its own. */
export async function changingThere (order: AnyOrder): Promise<Answer | undefined> {
  const there = changer()
  if (there === undefined) return undefined
  try {
    return await there.ask(order) as Answer
  } finally {
    changedThere(order)
  }
}

export function changingThereSync (order: AnyOrder): Answer | undefined {
  const block = changer()?.block
  if (block === undefined) return undefined
  try {
    return block(order) as Answer
  } finally {
    changedThere(order)
  }
}

/** The state now, in one read; while a change is being made, what it is once it is done. */
export async function stateNow (): Promise<State> {
  const started = Date.now()
  for (let tries = 0; ; tries += 1) {
    const state = await runAsking(peek())
    if (state !== undefined) return state
    if (Date.now() - started > linkTiming.readerWait) return (await changingThere(LOOK))?.state ?? await changing(looking())
    await new Promise((resolve) => setTimeout(resolve, pauseAfter(tries)))
  }
}

export function stateNowSync (twin: SyncOrivonFs): State {
  const started = Date.now()
  for (let tries = 0; ; tries += 1) {
    const state = runBlocking(twin, peek())
    if (state !== undefined) return state
    if (Date.now() - started > linkTiming.readerWait) return changingThereSync(LOOK)?.state ?? changingSync('fs', looking())
    pauseSync(pauseAfter(tries))
  }
}

export const linkOfChange = (change: Change): Omit<LinkEntry, 'path'> | undefined => change.target === null
  ? undefined
  : { target: change.target, ...(change.hard === undefined ? {} : { hard: change.hard, ...(change.soft === true ? { soft: true } : {}) }) }
