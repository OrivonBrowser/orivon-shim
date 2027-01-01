// Inside the Worker: runs a WASIX program for the page's ChildProcess, as a family of programs on a kernel of its
// own (wasix-family.ts), or as the one a `prepare` before it had started (wasix-held.ts).

import { resolve } from 'path/posix'
import type { Orivon } from '../../contracts/capability-api.js'
import { setOrivon } from '../orivon-global.js'
import type { PathError } from '../wasi/fds.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { LEAST_BYTES } from '../wasix/shared-reads.js'
import { computerStarted } from './computer-start.js'
import { LaterFiles } from './later-files.js'
import { laterSource, servedFilesFs, type Later } from './served-files-fs.js'
import type { StoreFs } from '../fs/link-store.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { E } from '../wasix/errno.js'
import type { Program } from '../wasix/kernel/types.js'
import { placedFunctions } from '../wasix/casts-table.js'
import { catchesAll } from '../wasix/catch-all.js'
import { asksForPreemption } from '../wasix/preempt-checks.js'
import { Brought } from '../wasix/kernel/vfs/made/brought.js'
import { ungrantedAsEmpty } from './ungranted-fs.js'
import { keepProgram, programOf, startedAs } from '../wasix/kernel/programs/index.js'
import { digestOf, prepareProgram } from '../wasix/kernel/programs/prepare.js'
import { isRunnable } from '../wasix/kernel/programs/runnable.js'
import { readModuleInfo } from '../wasix/module-info.js'
import { createOrivonClient } from './orivon-client.js'
import { KeptParent, type ParentChannel } from './parent.js'
import { createPickedChannel } from './picked-client.js'
import type { AheadArchive, AheadFile, HeldStart, ServedFile, SpawnProgram, SpawnStart } from './protocol.js'
import { ANOTHER_FILE, filesIn, keptOnce, programAnswer, siteBytes } from './site-bytes.js'
import { FAR_LOCKS } from './symbols.js'
import type { FarLocks } from './far-locks.js'
import { PipeReader } from './stdin-pipe.js'
import { Family } from './wasix-family.js'
import { asksFor, Held, type Page, type Ready } from './wasix-held.js'
import { PipeInput } from './wasix-input.js'
import { workersGone } from '../wasix/kernel/launch.js'
import { letGo, type Tab } from '../wasix/tab-share.js'
import { stamp } from '../wasix/stamp.js'

/** Their locks come back a moment before their threads are done, and a Worker ended in between leaves those for good. */
const LINGER_MS = 500
/** How long they are waited for at most: one that computes takes two seconds, and four hundred on a busy computer most of a minute. */
const MOST_LINGER_MS = 120_000

const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'

const listOf = (url: string | readonly string[]): readonly string[] => typeof url === 'string' ? [url] : url

async function readAhead (urls: readonly string[]): Promise<Ready> {
  const answer = await programAnswer(urls)
  const copy = answer.clone()
  // Not every answer can be compiled as it comes: the bytes are compiled then.
  const streamed = (async () => await WebAssembly.compileStreaming(answer))().catch(() => undefined)
  const bytes = new Uint8Array(await copy.arrayBuffer())
  stamp('its program is read')
  const made = await madeOf(bytes, streamed)
  stamp('its program is ready')
  return { bytes, made }
}

/**
 * The program ready to run: as it was compiled on its way, where its bytes run as they are. One an older version rewrote is not made anew
 * here, which would be a second compilation, kept for no later visit: its memory grows by what it asks for (../wasix/memory-size.ts).
 */
async function madeOf (bytes: Uint8Array, streamed: Promise<WebAssembly.Module | undefined>): Promise<Ready['made']> {
  if (!isRunnable(bytes)) return await prepareProgram(bytes)
  const key = await digestOf(bytes)
  const module = await streamed
  // As it was published, so the calls of another type it was published with, if any: adding them now would be a second compilation.
  if (module === undefined) return await prepareProgram(bytes)
  const info = readModuleInfo(bytes)
  return { key, module, info: { ...info, table: placedFunctions(bytes, info), catchesAll: catchesAll(bytes, info) }, casts: true, checksLoops: false }
}

/** A larger one the program's threads read by themselves. */
const forThreads = (bytes: Uint8Array): Uint8Array => bytes.length < LEAST_BYTES ? bytes : keptOnce(bytes)

const sameList = (one: readonly string[], other: readonly string[]): boolean => one.length === other.length && one.every((url, at) => url === other[at])

/** A file that is the program itself (a `/bin/sh` of the site's own, say) is the program's bytes, held once. */
async function readFiles (files: readonly AheadFile[], archives: readonly AheadArchive[], urls: readonly string[], program: Promise<Ready | undefined>): Promise<readonly ServedFile[]> {
  const [single, archived] = await Promise.all([
    Promise.all(files.map(async ({ url, sha256, path, gzip }) => {
      const from = listOf(url)
      const ready = sameList(from, urls) ? await program : undefined
      return { path, bytes: ready?.made.key === sha256 ? ready.bytes : forThreads(await siteBytes(from, sha256, path, { gzip })) }
    })),
    Promise.all(archives.map(async ({ url, sha256, files: inside, gzip }) => filesIn({ bytes: forThreads(await siteBytes(listOf(url), sha256, listOf(url)[0] as string, { gzip })), files: inside })))
  ])
  return [...single, ...archived.flat()]
}

/** What a `prepare` before the start named: read, made ready and started since then, and read again by the start where that failed. */
export class Ahead {
  readonly #urls: readonly string[]
  readonly #files: readonly AheadFile[]
  readonly #archives: readonly AheadArchive[]
  readonly #first: Promise<Ready | undefined>
  readonly #firstFiles: Promise<readonly ServedFile[] | undefined>
  readonly #start: HeldStart | undefined
  readonly #held: Promise<Held | undefined>
  /** A start asked for something else before the program was started: it is not, then. */
  #unwanted = false

  constructor (url: string | readonly string[], files: readonly AheadFile[] = [], held?: HeldStart, wasm: typeof WebAssembly = WebAssembly, archives: readonly AheadArchive[] = []) {
    this.#urls = listOf(url)
    this.#files = files
    this.#archives = archives
    this.#first = readAhead(this.#urls).catch(() => undefined)
    this.#firstFiles = readFiles(files, archives, this.#urls, this.#first).catch(() => undefined)
    this.#start = held
    this.#held = held === undefined ? Promise.resolve(undefined) : this.#hold(held, wasm).catch((error: unknown) => {
      stamp(`not held: ${String((error as Error | undefined)?.message ?? error)}`)
      return undefined
    })
  }

  /** Nothing runs of bytes that are not the ones the page's list names. */
  async #hold (held: HeldStart, wasm: typeof WebAssembly): Promise<Held | undefined> {
    const [ready, files] = await Promise.all([this.#first, this.#firstFiles])
    if (this.#unwanted) return undefined
    if (ready?.made.key !== held.key || files === undefined) throw new Error('the site did not answer with the files its list names')
    if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) return undefined
    // A page that starts a program before its own code runs may not know yet what the site's others count from.
    return await Held.start({ ...held, started: held.started ?? await computerStarted() }, ready, files, wasm)
  }

  /** Where the program that was started ahead counts for the page. */
  get tab (): Tab | undefined { return this.#start?.resources?.tab }

  async ready (): Promise<Ready> { return await this.#first ?? await readAhead(this.#urls) }
  async files (): Promise<readonly ServedFile[]> { return await this.#firstFiles ?? await readFiles(this.#files, this.#archives, this.#urls, this.#first) }

  /** The program that was started ahead, gone on as `start` says. Undefined where `start` asks for something else, which waits for nothing of it then, or where it did not get as far. */
  async take (start: SpawnStart, page: Page, parent: ParentChannel): Promise<Held | undefined> {
    if (this.#start === undefined) return undefined
    if (asksFor(start, this.#start)) {
      const held = await this.#held
      return await held?.goOn(start, page, parent) === true ? held : undefined
    }
    this.#unwanted = true
    void this.#held.then((held) => { held?.letGo(start, page) })
    return undefined
  }
}

type Threaded = Extract<SpawnProgram, { kind: 'threaded' }>

/** The program's bytes, and it ready to run where that is still to do for a kernel after this one too. */
async function readied ({ bytes, key, prepared }: Threaded, wasm: typeof WebAssembly, keeps: boolean, preempt: boolean | undefined, ahead: Ahead | undefined): Promise<{ readonly bytes: Uint8Array, readonly made?: Ready['made'] }> {
  if (bytes !== undefined) return { bytes, ...(keeps && prepared === undefined ? { made: await prepareProgram(bytes, wasm, preempt) } : {}) }
  const ready = await ahead?.ready()
  // Nothing has run yet of bytes that are not the ones that were asked for.
  if (ready === undefined || ready.made.key !== key) throw new Error(`it ${ANOTHER_FILE}`)
  return ready
}

/** What is fetched as it is opened, the ones the list names fetched before. */
function laterOf ({ later, packs = [], ahead, env }: SpawnStart): Later | undefined {
  if (later === undefined) return undefined
  const fetched = new LaterFiles({ log: env['ORIVON_FILES_LOG'] === '1' })
  if (ahead !== undefined) void fetched.ahead([...later, ...packs], ahead)
  return { files: later, fetched }
}

interface Files {
  /** Among the app's; undefined where the start names none at all. */
  readonly app: readonly ServedFile[] | undefined
  /** Those of them that are fetched as they are opened. */
  readonly later: Later | undefined
  readonly brought: Brought | undefined
}

const isOutside = ({ path }: { readonly path: string }): boolean => path.startsWith('/')
const isInApp = (file: { readonly path: string }): boolean => !isOutside(file)

/** The files `start` brings, the ones read ahead of it included. */
async function filesOf ({ files, filesAhead, archives, program }: SpawnStart, ahead: Ahead | undefined, later: Later | undefined): Promise<Files> {
  const all = [...files ?? [], ...filesAhead === true ? await ahead?.files() ?? [] : [], ...archives?.flatMap(filesIn) ?? []]
  const named = files !== undefined || filesAhead === true || archives !== undefined
  const outside = all.filter(isOutside)
  const fetched = later?.files.filter(isOutside) ?? []
  const placed = program.kind === 'threaded' && program.placed === true
  if (!placed && outside.length === 0 && fetched.length === 0) return { app: named ? all : undefined, later, brought: undefined }
  const brought = new Brought(outside)
  for (const file of fetched) brought.addLater(file.path, laterSource(file, (later as Later).fetched))
  return { app: named ? all.filter(isInApp) : undefined, later: later === undefined ? undefined : { ...later, files: later.files.filter(isInApp) }, brought }
}

/** Four bytes at a time: a program may have fifty million. */
function sameBytes (one: Uint8Array, other: Uint8Array): boolean {
  if (one === other || one.length !== other.length) return one === other
  const [a, b] = [one, other].map(({ buffer, byteOffset, length }) => new DataView(buffer, byteOffset, length)) as [DataView, DataView]
  let at = 0
  for (; at + 4 <= one.length; at += 4) if (a.getInt32(at) !== b.getInt32(at)) return false
  return one.subarray(at).every((byte, index) => byte === other[at + index])
}

/** Whether the file that the start brings at `at` is the program, whose digest is `contents`. */
function isProgram (at: string, { later }: SpawnStart, { app, brought }: Files, { bytes, contents }: Program): boolean {
  const isAt = ({ path }: { readonly path: string }): boolean => resolve(VIRTUAL_ROOT, path) === at
  if (later?.some((one) => isAt(one) && one.sha256 === contents)) return true
  const outside = brought?.at(at)
  const file = app?.find(isAt)?.bytes ?? (outside instanceof Map ? undefined : outside?.about?.whole?.())
  return file !== undefined && sameBytes(file, bytes)
}

/** Every Worker this one made is gone. */
export async function allGone (): Promise<void> {
  await workersGone(MOST_LINGER_MS)
  await new Promise((resolve) => { setTimeout(resolve, LINGER_MS) })
}

/** Runs the program, then waits for its Workers to be gone: this one is over when this returns (end-later.ts). */
export async function runThreaded (start: SpawnStart, program: Threaded, parent: ParentChannel, wasm: typeof WebAssembly, ahead?: Ahead): Promise<void> {
  await run(start, program, parent, wasm, ahead)
  await allGone()
  for (const tab of [start.resources?.tab, ahead?.tab]) if (tab !== undefined) letGo(tab)
}

async function run (start: SpawnStart, program: Threaded, parent: ParentChannel, wasm: typeof WebAssembly, ahead?: Ahead): Promise<void> {
  const fail = (message: string, code: string = 'ENOEXEC'): void => { parent.post({ type: 'failed', error: { name: 'Error', message, code, ...(code === 'ENOMEM' ? { errno: -12 } : {}) } }) }
  if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) {
    fail(NOT_ISOLATED)
    return
  }
  // What the page sends from now on is kept for whichever family it turns out to be for.
  const kept = new KeptParent(parent)
  const orivon = createOrivonClient(start.orivon) as unknown as Orivon
  const picks = start.picks === true ? createPickedChannel((call) => { parent.post(call) }) : undefined
  if (picks !== undefined) parent.onMessage((message) => { picks.receive(message) })
  // The link store (../fs/links.ts) reads the app's files through it, as the rest of `fs` does.
  if ((globalThis as { orivon?: unknown }).orivon === undefined) setOrivon(orivon)
  const cwd = start.preopens['.'] ?? '/'
  const folder = cwd.startsWith(`${VIRTUAL_ROOT}/`) ? cwd.slice(VIRTUAL_ROOT.length + 1) : '.'
  const input = start.stdinPipe === undefined ? undefined : new PipeInput(new PipeReader(start.stdinPipe))

  const own = ungrantedAsEmpty(orivon.fs as StoreFs)
  const disk = picks?.fs(own) ?? own
  // Made once: it begins to fetch.
  const later = laterOf(start)
  const held = await ahead?.take(start, { orivon, fs: disk, input, folder, later }, kept)
  if (held !== undefined) {
    kept.settled()
    const { made } = await (ahead as Ahead).ready()
    parent.post({ type: 'started', takesSignals: true, ...(start.returnPrepared === true ? { prepared: made } : {}) })
    held.tell(parent)
    await held.toEnd()
    return
  }

  const family = new Family(start, kept)
  kept.settled()
  let made: Ready['made'] | undefined
  const runs = async (): Promise<void> => {
    const given = await filesOf(start, ahead, later)
    const fs = given.app === undefined && given.later === undefined ? disk : servedFilesFs(disk, given.app ?? [], folder, given.later)
    const kernel = family.open({ fs, net: orivon.net as unknown as SocketNet | undefined, input, brought: given.brought, farLocks: (orivon as { [FAR_LOCKS]?: FarLocks })[FAR_LOCKS] }, wasm)
    stamp('its kernel is made')
    // Prepared here and not by the page, whose thread the rewrite and the digest would hold.
    const ready = await readied(program, wasm, start.returnPrepared === true, asksForPreemption(Object.entries(start.env).map(([name, value]) => `${name}=${value}`), start.terminal !== undefined), ahead)
    made = ready.made
    if (program.placed === true) given.brought?.add(program.path, ready.bytes)
    let loaded = await programOf(kernel, program.path, ready.bytes, program.prepared ?? made)
    if (program.placed !== true) {
      keepProgram(kernel, program.path, ready.bytes)
      loaded = await startedAs(kernel, loaded, start.args[0] ?? '', cwd, (at) => isProgram(at, start, given, loaded))
    }
    stamp('compiled')
    await family.run(loaded, start.args)
  }
  try {
    await Promise.race([runs(), family.givenUp])
  } catch (error) {
    family.close()
    const { errno } = (error ?? {}) as Partial<PathError>
    if (errno === E.NOMEM || errno === E.AGAIN) fail('the program cannot be started: there is no memory left for another one', 'ENOMEM')
    else fail(`the program cannot be started: ${String((error as Error)?.message ?? error)}`)
    await family.closed()
    return
  }
  parent.post({ type: 'started', takesSignals: true, ...(made === undefined ? {} : { prepared: made }) })
  await family.toEnd()
}
