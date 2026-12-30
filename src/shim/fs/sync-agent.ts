// The page's synchronous calls past what its blocking channel carries: a file over 2 MiB, and a tree the browser will
// not measure in one call. The channel is seven calls by path, each answered at once, so the work is handed to something
// that runs while the page does not return to its event loop, and the page spins until it sees the result:
//
// - a helper, a child forked in the app's child host (sync-agent-worker.js), which answers in a reply file;
// - for a write with no helper yet, `orivon.fs.writeFile` of a temporary name, posted and never awaited, then renamed
//   once `stat` shows it whole.
//
// The helper is forked when something first asks for it, so a page that never needs it forks nothing, and it can answer
// only after the page has returned to its event loop once since (starting a child needs a turn). A program that needs it
// on its first lines is held until it can: the plugin puts that wait before the entry (sync-hold.ts). README.md, "Large
// files on the page".

import { createRemoteWorker, hasChildHost } from '../child-process/host-client.js'
import { currentScriptSrc } from '../current-script.js'
import { getOrivon } from '../orivon-global.js'
import type { SpawnSyncRequest } from '../child-process/spawn-sync.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { callDeadline } from '../worker/call-deadline.js'
import type { FromWorker, ToWorker, WorkerLike } from '../worker/protocol.js'
import { type RealmView, realmToken } from '../worker/realm-views.js'
import { SYNCHRONOUS } from '../worker/sync-channel.js'
import type { SyncOrivonFs } from './sync-orivon.js'
import { holdWritten } from './held-writes.js'
import { ownBytes } from './own-bytes.js'
import { isHeld } from './while-held.js'
import { appFs, diskPathNow } from './disk-names.js'
import { unansweredCalls } from './unanswered.js'
import { OrivonFsUnsupportedError } from './unsupported.js'
import { isRootPath } from './root-path.js'

/** The browser's cap on one synchronous read or write of the page. */
export const PAGE_CAP = 2 * 1024 * 1024
/** A reply file's header, and what is left of one synchronous read for the bytes after it. */
const HEADER = 12
const PART = PAGE_CAP - HEADER
/** The name `shimAssets()` gives the helper's file, beside the bundle. */
export const AGENT_FILE = 'orivon-shim-sync-agent.js'
/** What the helper loads for a synchronous child, beside its own file (bundler/sync-agent.ts writes it). */
export const RUN_FILE = 'orivon-shim-sync-run.js'
const FOLDER = '.orivon-shim-sync'

/** How long a request may go unanswered before the helper is taken for gone: a minute, and a second for each MiB it carries. */
const answerWait = (bytes: number): number => 60_000 + bytes / 1024
/** How long a posted write may take to show its temporary file, and to stop growing, before it is taken for refused. */
const APPEAR_MS = 3000
/** How long a helper may take to say it can be asked before what waits for it goes on without one. */
const START_MS = 15_000
const STALL_MS = 30_000
/** How long the helper may take to say which realms there are. */
const REALMS_MS = 1000
const POSTS = 3

type Op = { readonly op: 'read', readonly path: string, readonly position: number, readonly length: number }
| { readonly op: 'write', readonly path: string, readonly data: Uint8Array }
| { readonly op: 'rm', readonly path: string }
| { readonly op: 'run', readonly modules: readonly string[], readonly spawn: SpawnSyncRequest }
| { readonly op: 'more', readonly position: number }

interface Agent {
  worker: WorkerLike
  readonly name: string
  ready: boolean
  dead: boolean
  seq: number
  /** Where the helper may load `RUN_FILE` from. */
  readonly runModules: readonly string[]
  readonly started: Promise<void>
  /** Who waits for what the helper says of the realms there are. */
  heardRealms?: ((said: HelperRealms) => void) | undefined
}

/** The pages whose helper runs, and the realms of the helper's own lock manager: the children and their threads. */
export interface HelperRealms { readonly helpers: readonly string[], readonly view?: RealmView }

let agent: Agent | undefined
/** What the last helper was made with, for the one that replaces it. */
let factory: ((url: string) => WorkerLike) | undefined
let given: readonly string[] | undefined
let noted = false
let launched = 0

/** The script holding this code, read while it runs: by the time the helper is first wanted another script may be. */
const SCRIPT = currentScriptSrc()

export function spin (ms: number): void {
  const end = performance.now() + ms
  while (performance.now() < end) { /* a page's main thread may not wait any other way */ }
}

const token = (): string => Math.random().toString(36).slice(2, 10)

/** The helper's file: beside the script that holds this code, else at the origin's root. */
function agentUrls (): readonly string[] {
  const page = (globalThis as { document?: { baseURI?: string } }).document
  // An ES module has no `currentScript`: the plugin records its address (bundler/sync-agent.ts).
  const moduleUrl = (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-script')] as string | undefined
  const beside = new URL(AGENT_FILE, moduleUrl || SCRIPT || page?.baseURI || globalThis.location.href)
  const root = new URL(`/${AGENT_FILE}`, globalThis.location.origin)
  const sameOrigin = beside.origin === globalThis.location.origin
  return sameOrigin && beside.href !== root.href ? [beside.href, root.href] : [root.href]
}

function send (current: Agent, message: unknown): void {
  current.worker.postMessage({ type: 'ipc', message } as ToWorker)
}

/**
 * Starts the helper at the first of `urls` that answers. `started` resolves once it can be asked, or once it cannot: no
 * address served it, it was refused its first file call, or it said nothing for `START_MS`.
 */
function launch (urls: readonly string[], name: string, create: (url: string) => WorkerLike, runModules: readonly string[]): Agent {
  let settle = (): void => {}
  const current: Agent = { worker: undefined as unknown as WorkerLike, name, ready: false, dead: false, seq: 0, runModules, started: new Promise<void>((resolve) => { settle = resolve }) }
  const fail = (): void => {
    current.dead = true
    clearTimeout(limit)
    current.worker?.terminate()
    settle()
  }
  const limit = setTimeout(fail, START_MS)
  const attempt = (index: number): void => {
    const worker = create(urls[index]!)
    current.worker = worker
    let over = false
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (current.dead || over) return
      const message = data.type === 'ipc' ? data.message as { ready?: boolean, realms?: HelperRealms } | null : undefined
      if (message?.realms !== undefined) { current.heardRealms?.(message.realms); return }
      const said = message?.ready
      if (said === true) {
        current.ready = true
        clearTimeout(limit)
        settle()
      } else if (said === false) {
        fail()
      } else if (data.type === 'failed' || data.type === 'exit') {
        over = true
        if (!current.ready && index + 1 < urls.length) attempt(index + 1)
        else fail()
      }
    }
    send(current, { op: 'hello', name })
  }
  attempt(0)
  return current
}

/**
 * Starts the helper in a page that has a child host; anywhere else there is none to start. One that was up and has ended
 * is replaced. One that never came up is not asked for again while the page lasts, so that a site which cannot have one
 * does not fork at every call.
 */
export function startSyncAgent (create?: (url: string) => WorkerLike, runModules?: readonly string[]): void {
  if (agent !== undefined && !(agent.dead && agent.ready)) return
  let make = create ?? factory
  if (make === undefined) {
    if (typeof (globalThis as { document?: unknown }).document === 'undefined' || !hasChildHost()) return
    make = (url) => createRemoteWorker({ type: 'fork', url, argv: ['node', new URL(url).pathname], env: {}, cwd: VIRTUAL_ROOT, serialization: 'advanced' })
    globalThis.addEventListener?.('pagehide', (event) => { pageHiding((event as PageTransitionEvent).persisted) })
  }
  factory = make
  // With no location to resolve against (a test), the plain name.
  given = runModules ?? given
  const urls = (globalThis as { location?: unknown }).location === undefined ? [`/${AGENT_FILE}`] : agentUrls()
  // The page's own name is in it, so that another page can tell whose helper still runs.
  agent = launch(urls, `${realmToken()}.${String(++launched)}`, make, given ?? urls.map((url) => url.slice(0, url.lastIndexOf('/') + 1) + RUN_FILE))
}

const hiding: Array<() => void> = []

/** `run` while the page can still block, before it goes: what it posted is not yet on the disk. */
export function onPageHiding (run: () => void): void { hiding.push(run) }

export function pageHiding (persisted: boolean): void {
  for (const run of hiding) {
    try { run() } catch (error) { console.error('orivon shim sync helper:', error) }
  }
  // The child outlives its page while another page of the app is open, so the page ends its own. It is told to end, not
  // ended: it still has to work through what was posted to it.
  if (!persisted && agent !== undefined) send(agent, { op: 'bye' })
}

/** The helper that can be asked now, as an identity: a descriptor's handle belongs to the one that opened it. */
export function readyAgent (): object | undefined { return usable() }

export function askAgent (twin: SyncOrivonFs, request: object, bytes: number): Uint8Array {
  const current = usable()
  if (current === undefined) throw orivonError('internal', 'the synchronous helper is not running', 'EIO')
  return ask(twin, current, timed(request) as Op, bytes)
}

/** `message` with the time after which the helper refuses it, where its caller set one. */
function timed (message: object): object {
  const before = callDeadline()
  return before === undefined ? message : { ...message, before }
}

/** A message the page does not wait for. */
export function postAgent (message: object): void {
  const current = usable()
  if (current !== undefined) send(current, timed(message))
}

export function stopSyncAgent (): void {
  agent?.worker.terminate()
  agent = undefined
}

/** Resolves once the helper can be asked, or once it is known that it cannot: a program then meets the page's own limits. */
export async function syncAgentReady (): Promise<void> {
  startSyncAgent()
  await agent?.started
}

/** What the helper sees of the site's other realms, or `undefined` where it cannot be asked. A page with no child host has no helper, nor had another. */
export async function askHelperRealms (): Promise<HelperRealms | undefined> {
  startSyncAgent()
  await agent?.started
  const current = usable()
  if (current === undefined) return hasChildHost() ? undefined : { helpers: [] }
  return await new Promise((resolve) => {
    const limit = setTimeout(() => { resolve(undefined) }, REALMS_MS)
    current.heardRealms = (said) => { clearTimeout(limit); resolve(said) }
    send(current, { op: 'realms' })
  })
}

/**
 * Records that the site holds a file over the page's cap, so that the next load is held until the helper is up. A
 * program whose own code names a call that reads such a file also gets the helper now.
 */
export function noteLarge (): void {
  if (namesSync()) startSyncAgent()
  if (noted) return
  noted = true
  const twin = (getOrivon() as unknown as Record<symbol, { fs: SyncOrivonFs } | undefined>)[SYNCHRONOUS]?.fs
  // A Worker's twin, the one with `open`: the mark is on disk before the call that made the file returns, since a child may
  // exit on its next line. The page's own channel is left alone, and writes it behind.
  if (twin?.open !== undefined) {
    try {
      twin.mkdir(FOLDER, { recursive: true })
      twin.writeFile(`${FOLDER}/large`, new Uint8Array(0))
    } catch { noted = false }
    return
  }
  void (async () => {
    const fs = appFs()
    await fs.mkdir(FOLDER, { recursive: true })
    await fs.writeFile(`${FOLDER}/large`, new Uint8Array(0))
  })().catch(() => { noted = false })
}

/** Whether the program's own code names a synchronous call that needs the helper, as the hold before its entry noted. */
function namesSync (): boolean { return (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-names')] === true }

/** A helper that has been started and cannot be asked yet. */
export function helperStarting (): boolean { return agent !== undefined && !agent.ready && !agent.dead }

/** Whether an asynchronous call should learn a file's size: a large one would have it wait for a helper. */
export function helperMayBeWaitedFor (): boolean {
  if (!namesSync()) return false
  if (agent !== undefined) return helperStarting()
  return factory !== undefined || (typeof (globalThis as { document?: unknown }).document !== 'undefined' && hasChildHost())
}

/**
 * An asynchronous call met a file over the cap. The helper is started where the program names a call that needs it, and
 * the answer is what that call waits for before it answers, so that the next synchronous one finds it up: `undefined`
 * where there is nothing to wait for. It settles by `START_MS` whether or not a helper came.
 */
export function largeSeen (): Promise<void> | undefined {
  noteLarge()
  return helperStarting() ? agent!.started : undefined
}

/**
 * The first synchronous call of a program that names a large-file one starts the helper behind it, so that what another
 * program or an earlier version put in the site's folder can be read once the page has returned to its event loop.
 */
export function startBehind (): void {
  if (agent !== undefined || !namesSync()) return
  try { startSyncAgent() } catch (error) { console.error('orivon shim sync helper:', error) }
}

// What the hold before an entry calls (sync-hold.ts), which imports nothing of the shim: in a built Electron app the
// helper's code is the runtime's and the hold is the app bundle's.
;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-ready')] = syncAgentReady

function orivonError (code: string, message: string, platformCode?: string): Error {
  return Object.assign(new Error(message), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
}

/**
 * One request, and the reply file polled until it carries that request's number. `until` is the page's own clock for a
 * child with a `timeout`; a long request says it is alive by counting in bytes 4 to 8, which puts the wait off.
 */
function ask (twin: SyncOrivonFs, current: Agent, request: Op, bytes: number, until = Infinity): Uint8Array {
  const seq = ++current.seq
  send(current, { seq, ...request })
  const path = `${FOLDER}/${current.name}/reply`
  let deadline = performance.now() + answerWait(bytes)
  let beat: number | undefined
  for (let gap = 2; ; gap = Math.min(gap * 1.5, 20)) {
    spin(gap)
    let reply: Uint8Array | undefined
    try {
      reply = twin.readFile(path)
    } catch (error) {
      // A refused poll is asked again at the next turn of the loop, and so is one that met the helper writing on Windows.
      if ((error as { code?: unknown }).code !== 'limit' && !isHeld(error)) throw error
    }
    if (reply !== undefined && reply.length >= HEADER) {
      const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
      const length = view.getUint32(8)
      if (view.getUint32(0) === seq && reply.length >= HEADER + length) {
        const body = reply.subarray(HEADER, HEADER + length)
        if (view.getUint32(4) === 0) return body
        const error = JSON.parse(new TextDecoder().decode(body)) as { code?: string, platformCode?: string, message?: string }
        throw orivonError(error.code ?? 'internal', error.message ?? 'the synchronous helper failed', error.platformCode)
      }
    }
    if (reply !== undefined && reply.length >= 8) {
      const count = new DataView(reply.buffer, reply.byteOffset, reply.byteLength).getUint32(4)
      if (beat !== undefined && count !== beat) deadline = performance.now() + answerWait(bytes)
      beat = count
    }
    if (performance.now() > until) throw orivonError('internal', 'the child ran past its timeout', 'ETIMEDOUT')
    if (performance.now() > deadline) {
      current.dead = true
      current.worker.terminate()
      throw orivonError('internal', 'the synchronous helper stopped answering', 'EIO')
    }
  }
}

const usable = (): Agent | undefined => agent !== undefined && agent.ready && !agent.dead ? agent : undefined

/** The whole of a file of `size` bytes, in parts, or `undefined` where there is no helper to ask. */
export function readLarge (twin: SyncOrivonFs, path: string, size: number): Uint8Array | undefined {
  noteLarge()
  const current = usable()
  if (current === undefined) { startSyncAgent(); return undefined }
  const out = new Uint8Array(size)
  let position = 0
  while (position < size) {
    const length = Math.min(PART, size - position)
    const part = ask(twin, current, { op: 'read', path: diskPathNow(path), position, length }, length)
    out.set(part, position)
    position += part.length
    // Shorter than asked: the file shrank since its `stat`.
    if (part.length < length) return out.subarray(0, position)
  }
  return out
}

/** The posted writes with no answer yet: none is answered until the page has run again. */
let unanswered = 0
/** A posted write is waiting in the page, and no call has been answered since: another would wait behind it. */
let holding = false

function notSent (): Error {
  return new OrivonFsUnsupportedError(
    'fs.writeFileSync',
    'the browser has not taken this write: a page sends only so many large file calls at once, and the ones before it are answered once the page runs again. The call works once the helper for files over 2 MiB is running',
    'ERR_ORIVON_FS_SYNC_UNSUPPORTED'
  )
}

/** A write posted to the browser and watched by `stat`: an error of it is never seen, only that the file does not come. */
function postedWrite (twin: SyncOrivonFs, path: string, data: Uint8Array): void {
  const part = `${path}.orivon-shim-${token()}.part`
  const onDisk = diskPathNow(part)
  const bytes = ownBytes(data)
  const sizeOf = (): number => {
    try {
      return twin.stat(part).size
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code === 'notFound' || code === 'limit') return -1
      throw error
    }
  }
  if (holding) throw notSent()
  let posts = 0
  let size = -1
  let changed = performance.now()
  /** Set once this call has ended: a post that lands after that has a temporary file to take away. */
  let over: 'failed' | 'written' | undefined
  const post = (): void => {
    posts += 1
    unanswered += 1
    changed = performance.now()
    // By the disk's name and in one call: more than one would wait for the event loop, which this one holds.
    void getOrivon().fs.writeFile(onDisk, bytes)
      .then(async () => { if (over === 'failed' || (over === 'written' && posts > 1)) await appFs().rm(part) })
      .catch(() => {})
      .finally(() => { unanswered -= 1; holding = false })
  }
  post()
  for (let gap = 2; size !== data.length; gap = Math.min(gap * 1.5, 20)) {
    spin(gap)
    const now = sizeOf()
    if (now !== size) { size = now; changed = performance.now(); continue }
    const quiet = performance.now() - changed
    if (size < 0 && quiet > APPEAR_MS + data.length / 100_000 && posts < POSTS) post()
    else if (quiet > (size < 0 ? APPEAR_MS + data.length / 100_000 : STALL_MS)) {
      over = 'failed'
      try { twin.rm(part) } catch { /* it never came */ }
      // Never shown while other calls wait for an answer: it is in line behind them, and nothing was refused.
      if (size < 0 && (unanswered > posts || unansweredCalls.count > 0)) {
        holding = true
        // A microtask runs before any answer can come, so it would only wait again.
        setTimeout(() => { holding = false }, 0)
        throw notSent()
      }
      throw orivonError('internal', 'the file could not be written: the browser refused it, as past the storage quota', 'ENOSPC')
    }
  }
  twin.rename(part, path)
  over = 'written'
}

/** Holds what a posted write put on the disk (held-writes.ts). A refused `stat` only means it is not held. */
function holdPosted (twin: SyncOrivonFs, path: string, data: Uint8Array): void {
  let stat
  try { stat = twin.stat(path) } catch { return }
  holdWritten(path, data, stat, agent?.started)
}

function isFolder (twin: SyncOrivonFs, path: string): boolean {
  try {
    return twin.stat(path).isDirectory
  } catch (error) {
    if ((error as { code?: unknown }).code === 'notFound') return false
    throw error
  }
}

export function writeLarge (twin: SyncOrivonFs, path: string, data: Uint8Array): void {
  // Asked before either route: the browser's asynchronous write makes a missing folder, which Node's does not, and a
  // posted write reports no error at all.
  const slash = path.lastIndexOf('/')
  if (slash > 0 && !isRootPath(path.slice(0, slash))) twin.stat(path.slice(0, slash))
  if (isFolder(twin, path)) throw orivonError('invalid', 'illegal operation on a directory', 'EISDIR')
  noteLarge()
  startSyncAgent()
  const current = usable()
  if (current === undefined) {
    postedWrite(twin, path, data)
    holdPosted(twin, path, data)
  } else ask(twin, current, { op: 'write', path: diskPathNow(path), data: ownBytes(data) }, data.length)
}

/** Removes a tree the browser will not measure in one call; false where there is no helper to ask. */
export function removeLarge (twin: SyncOrivonFs, path: string): boolean {
  noteLarge()
  const current = usable()
  if (current === undefined) { startSyncAgent(); return false }
  ask(twin, current, { op: 'rm', path: diskPathNow(path) }, 0)
  return true
}

/** How long past a child's own `timeout` the page waits for the helper to say it ended. */
const TIMEOUT_GRACE_MS = 10_000

export type SyncRun = (twin: SyncOrivonFs, request: SpawnSyncRequest, timeout: number | undefined) => Uint8Array | 'timeout'

/** A synchronous child run by the helper, its result in parts; `undefined` where there is no helper to ask. */
export function pageRunner (): SyncRun | undefined {
  const current = usable()
  if (current === undefined) return undefined
  return (twin, request, timeout) => {
    const until = timeout === undefined || timeout <= 0 ? Infinity : performance.now() + timeout + TIMEOUT_GRACE_MS
    try {
      const first = ask(twin, current, { op: 'run', modules: current.runModules, spawn: request }, request.input?.length ?? 0, until)
      const total = new DataView(first.buffer, first.byteOffset, first.byteLength).getUint32(0)
      const out = new Uint8Array(total)
      out.set(first.subarray(4))
      for (let position = first.length - 4; position < total;) {
        const part = ask(twin, current, { op: 'more', position }, PART)
        out.set(part, position)
        position += part.length
      }
      return out
    } catch (error) {
      if ((error as { platformCode?: unknown }).platformCode === 'ETIMEDOUT') return 'timeout'
      throw error
    }
  }
}
