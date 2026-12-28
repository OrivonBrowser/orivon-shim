// Inside the Worker: runs a WASIX program for the page's ChildProcess, as a family of programs on a kernel of its
// own (wasix-family.ts), or as the one a `prepare` before it had started (wasix-held.ts).

import type { Orivon } from '../../contracts/capability-api.js'
import { setOrivon } from '../orivon-global.js'
import type { PathError } from '../wasi/fds.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { shareBytes } from '../wasix/shared-bytes.js'
import { LEAST_BYTES } from '../wasix/shared-reads.js'
import { LaterFiles } from './later-files.js'
import { servedFilesFs, type Later } from './served-files-fs.js'
import type { StoreFs } from '../fs/link-store.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { E } from '../wasix/errno.js'
import { placedFunctions } from '../wasix/casts-table.js'
import { asksForPreemption } from '../wasix/preempt-checks.js'
import { keepProgram, programOf } from '../wasix/kernel/programs/index.js'
import { digestOf, prepareProgram } from '../wasix/kernel/programs/prepare.js'
import { isRunnable } from '../wasix/kernel/programs/runnable.js'
import { readModuleInfo } from '../wasix/module-info.js'
import { createOrivonClient } from './orivon-client.js'
import { KeptParent, type ParentChannel } from './parent.js'
import { createPickedChannel } from './picked-client.js'
import type { AheadFile, HeldStart, ServedFile, SpawnProgram, SpawnStart } from './protocol.js'
import { PipeReader } from './stdin-pipe.js'
import { Family } from './wasix-family.js'
import { asksFor, Held, type Page, type Ready } from './wasix-held.js'
import { PipeInput } from './wasix-input.js'
import { stamp } from '../wasix/stamp.js'

// The browser ends the Workers a Worker has told to end only while that Worker is alive: one that closes at once leaves
// them running, each with its program's memory.
const LINGER_MS = 100

const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'
const ANOTHER_FILE = 'is not the file asked for: its SHA-256 differs'

async function read (url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} could not be read: the site answered ${String(response.status)}`)
  return new Uint8Array(await response.arrayBuffer())
}

async function readAhead (url: string): Promise<Ready> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} could not be read: the site answered ${String(response.status)}`)
  const copy = response.clone()
  // Not every answer can be compiled as it comes: the bytes are compiled then.
  const streamed = (async () => await WebAssembly.compileStreaming(response))().catch(() => undefined)
  const bytes = new Uint8Array(await copy.arrayBuffer())
  stamp('its program is read')
  const made = await madeOf(bytes, streamed)
  stamp('its program is ready')
  return { bytes, made }
}

/** The program ready to run: as it was compiled on its way, where its bytes run as they are. */
async function madeOf (bytes: Uint8Array, streamed: Promise<WebAssembly.Module | undefined>): Promise<Ready['made']> {
  if (!isRunnable(bytes)) return await prepareProgram(bytes)
  const key = await digestOf(bytes)
  const module = await streamed
  // As it was published, so the calls of another type it was published with, if any: adding them now would be a second compilation.
  if (module === undefined) return await prepareProgram(bytes)
  const info = readModuleInfo(bytes)
  return { key, module, info: { ...info, table: placedFunctions(bytes, info) }, casts: true, checksLoops: false }
}

async function readFile ({ url, sha256, path }: AheadFile): Promise<ServedFile> {
  const bytes = await read(url)
  if (await digestOf(bytes) !== sha256) throw new Error(`${path} ${ANOTHER_FILE}`)
  // The program's threads read a larger one by themselves.
  return { path, bytes: bytes.length < LEAST_BYTES || typeof SharedArrayBuffer === 'undefined' ? bytes : shareBytes(bytes) }
}
/** A file that is the program itself (a `/bin/sh` of the site's own, say) is the program's bytes, held once. */
const readFiles = async (files: readonly AheadFile[], url: string, program: Promise<Ready | undefined>): Promise<readonly ServedFile[]> =>
  await Promise.all(files.map(async (file) => {
    const ready = file.url === url ? await program : undefined
    return ready?.made.key === file.sha256 ? { path: file.path, bytes: ready.bytes } : await readFile(file)
  }))

/** What a `prepare` before the start named: read, made ready and started since then, and read again by the start where that failed. */
export class Ahead {
  readonly #url: string
  readonly #files: readonly AheadFile[]
  readonly #first: Promise<Ready | undefined>
  readonly #firstFiles: Promise<readonly ServedFile[] | undefined>
  readonly #start: HeldStart | undefined
  readonly #held: Promise<Held | undefined>
  /** A start asked for something else before the program was started: it is not, then. */
  #unwanted = false

  constructor (url: string, files: readonly AheadFile[] = [], held?: HeldStart, wasm: typeof WebAssembly = WebAssembly) {
    this.#url = url
    this.#files = files
    this.#first = readAhead(url).catch(() => undefined)
    this.#firstFiles = readFiles(files, url, this.#first).catch(() => undefined)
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
    return await Held.start(held, ready, files, wasm)
  }

  async ready (): Promise<Ready> { return await this.#first ?? await readAhead(this.#url) }
  async files (): Promise<readonly ServedFile[]> { return await this.#firstFiles ?? await readFiles(this.#files, this.#url, this.#first) }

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

/** The files `start` brings, the ones read ahead of it included. */
async function filesOf ({ files, filesAhead }: SpawnStart, ahead: Ahead | undefined): Promise<readonly ServedFile[] | undefined> {
  return filesAhead === true ? [...files ?? [], ...await ahead?.files() ?? []] : files
}

/** What is fetched as it is opened, the ones the list names fetched before. */
function laterOf ({ later, packs = [], ahead, env }: SpawnStart): Later | undefined {
  if (later === undefined) return undefined
  const fetched = new LaterFiles({ log: env['ORIVON_FILES_LOG'] === '1' })
  if (ahead !== undefined) void fetched.ahead([...later, ...packs], ahead)
  return { files: later, fetched }
}

/** Runs the program, then lingers: the caller closes this Worker as soon as this returns. */
export async function runThreaded (start: SpawnStart, program: Threaded, parent: ParentChannel, wasm: typeof WebAssembly, ahead?: Ahead): Promise<void> {
  await run(start, program, parent, wasm, ahead)
  await new Promise((resolve) => { setTimeout(resolve, LINGER_MS) })
}

async function run (start: SpawnStart, program: Threaded, parent: ParentChannel, wasm: typeof WebAssembly, ahead?: Ahead): Promise<void> {
  const fail = (message: string, code: string = 'ENOEXEC'): void => { parent.post({ type: 'failed', error: { name: 'Error', message, code } }) }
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

  const own = orivon.fs as StoreFs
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
  try {
    const files = await filesOf(start, ahead)
    const kernel = family.open({ fs: files === undefined && later === undefined ? disk : servedFilesFs(disk, files ?? [], folder, later), net: orivon.net as unknown as SocketNet | undefined, input }, wasm)
    stamp('its kernel is made')
    // Prepared here and not by the page, whose thread the rewrite and the digest would hold.
    const ready = await readied(program, wasm, start.returnPrepared === true, asksForPreemption(Object.entries(start.env).map(([name, value]) => `${name}=${value}`), start.terminal !== undefined), ahead)
    made = ready.made
    const loaded = await programOf(kernel, program.path, ready.bytes, program.prepared ?? made)
    keepProgram(kernel, program.path, ready.bytes)
    stamp('compiled')
    await family.run(loaded, start.args)
  } catch (error) {
    family.close()
    if ((error as Partial<PathError>)?.errno === E.NOMEM) fail('the program cannot be started: there is no memory left for another one', 'ENOMEM')
    else fail(`the program cannot be started: ${String((error as Error)?.message ?? error)}`)
    return
  }
  parent.post({ type: 'started', takesSignals: true, ...(made === undefined ? {} : { prepared: made }) })
  await family.toEnd()
}
