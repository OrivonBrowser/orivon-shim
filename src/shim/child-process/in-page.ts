// `spawn` with `inPage`: a WebAssembly program of the site's own, run in this page on the host this package carries and
// ended with it. Its Worker is the small one of a WASIX program's kernel (../worker/launch.ts), and it speaks to
// the same `ChildProcess` as any child. The program is fetched and checked once, and compiled by the first start's Worker,
// so this page's thread neither compiles nor rewrites it. Where the boot of a built app started it ahead
// (../../shim-electron/program-step.ts), a start that says the same takes that Worker.

import { RUNTIME_GLOBAL, type EarlyFacts, type RealmGlobal } from '../../shim-electron/seams.js'
import { invalidOption } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { getOrivon } from '../orivon-global.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (worker/launch-self.ts).
import { createChildWorker, loadChildRuntime } from '../worker/launch.js'
import type { FromWorker, ServedFile, ToWorker, WireError } from '../worker/protocol.js'
import { sameEnv } from '../worker/same-env.js'
import { familyResources } from '../wasix/kernel/family-resources.js'
import { digestOf, type Prepared } from '../wasix/kernel/programs/prepare.js'
import { shareBytes } from '../wasix/shared-bytes.js'
import type { ChildProcess } from './child.js'
import { programUrls, spawnError } from './program.js'
import { threadedProgram } from './program-threaded.js'
import { launchChild } from './spawn.js'
import { programRequest, type ProgramRequest } from './start-program.js'

export interface InPageFile { readonly path: string, readonly url: string, readonly sha256: string }

export interface InPageOption {
  /** The SHA-256 of the program's bytes, in hex: nothing else is run. */
  readonly sha256: string
  /** Files of the site the program sees among the app's, read-only, each checked before it runs. */
  readonly files?: readonly InPageFile[]
  /**
   * For the page's first start of this program: the Worker reads the program and the files itself, compiling the program as
   * it comes, and the page holds no copy. Meant for a program started once, with large files.
   */
  readonly ahead?: boolean
}

const HEX = /^[0-9a-f]{64}$/
const ANOTHER_FILE = 'is not the file asked for: its SHA-256 differs'
const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'
const NOT_WASIX = 'is not a WASIX program, which is what inPage runs'
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]

const originOf = (): string | undefined => (globalThis as { location?: { origin?: string } }).location?.origin

/** A path the app has for a file below its source tree, written in plain segments. */
function isAppPath (path: unknown): path is string {
  return typeof path === 'string' && path.startsWith(`${VIRTUAL_ROOT}/`) && !path.includes('\0') &&
    path.slice(VIRTUAL_ROOT.length + 1).split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

function fileOption (value: unknown, at: number): InPageFile {
  const name = `inPage.files[${String(at)}]`
  if (value === null || typeof value !== 'object') throw invalidOption(name, 'of type object', value)
  const { path, url, sha256 } = value as Record<string, unknown>
  if (!isAppPath(path)) throw invalidOption(`${name}.path`, `a file's path below ${VIRTUAL_ROOT}`, path)
  const origin = originOf()
  if (typeof url !== 'string' || (origin !== undefined && new URL(url, origin).origin !== origin)) throw invalidOption(`${name}.url`, 'a path of the site, from its root', url)
  if (typeof sha256 !== 'string' || !HEX.test(sha256)) throw invalidOption(`${name}.sha256`, 'a SHA-256 in hex, lower case', sha256)
  return { path, url, sha256 }
}

/** `inPage`, checked as Node checks its own options, at the call. */
export function inPageOption (value: unknown): InPageOption | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw invalidOption('inPage', 'of type object', value)
  const { sha256, files, ahead } = value as Record<string, unknown>
  if (ahead !== undefined && typeof ahead !== 'boolean') throw invalidOption('inPage.ahead', 'of type boolean', ahead)
  if (typeof sha256 !== 'string' || !HEX.test(sha256)) throw invalidOption('inPage.sha256', 'a SHA-256 in hex, lower case', sha256)
  const asked = ahead === true ? { sha256, ahead } : { sha256 }
  if (files === undefined) return asked
  if (!Array.isArray(files)) throw invalidOption('inPage.files', 'an instance of Array', files)
  const checked = files.map(fileOption)
  if (new Set(checked.map((file) => file.path)).size !== checked.length) throw invalidOption('inPage.files', 'a list with no path twice', files)
  return { ...asked, files: checked }
}

/** A refusal of the start: Node's error of a program that cannot start, the reason after it, and Orivon's code where Orivon refused. */
class Refusal extends Error {
  constructor (readonly why: string, readonly orivonCode?: string) { super(why) }
}

const startError = (request: ProgramRequest, cause: unknown): Error => {
  const { why, orivonCode } = cause instanceof Refusal ? cause : { why: String((cause as Error | undefined)?.message ?? cause), orivonCode: (cause as { code?: unknown } | undefined)?.code }
  return Object.assign(spawnError('ENOENT', request.command, request.args, why), typeof orivonCode === 'string' ? { orivonCode } : {})
}

// ---- The site's files, each read once for the page and held once, in memory its programs' Workers share

/** What the page has of a program: its bytes, and what the first Worker to compile it sent back. */
interface Kept { bytes?: Promise<Uint8Array> | undefined, prepared?: Prepared | undefined }

const programs = new Map<string, Kept>()
const fileBytes = new Map<string, Promise<Uint8Array>>()

async function checked (url: string, sha256: string, what: string): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new Refusal(`${what} could not be read: ${String((error as Error | undefined)?.message ?? error)}`, 'unavailable')
  }
  if (!response.ok) throw new Refusal(`${what} could not be read: the site answered ${String(response.status)}`, 'unavailable')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (await digestOf(bytes) !== sha256) throw new Refusal(`${what} ${ANOTHER_FILE}`, 'unavailable')
  return bytes
}

/** `work` once; asked again after a failure. */
function once (kept: Map<string, Promise<Uint8Array>>, key: string, work: () => Promise<Uint8Array>): Promise<Uint8Array> {
  let found = kept.get(key)
  if (found === undefined) {
    found = work()
    kept.set(key, found)
    found.catch(() => { kept.delete(key) })
  }
  return found
}

/** The program's bytes, checked: a WASIX one, or a refusal. */
async function programBytes (url: string, sha256: string, command: string): Promise<Uint8Array> {
  const bytes = await checked(url, sha256, command)
  if (!WASM_MAGIC.every((byte, at) => bytes[at] === byte) || threadedProgram(url, bytes) === undefined) throw new Refusal(`${command} ${NOT_WASIX}`)
  return shareBytes(bytes)
}

// ---- The Worker the boot started

interface Said {
  readonly path: string
  readonly sha256: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly pipes: readonly number[]
  readonly files: ReadonlyArray<{ readonly path: string, readonly sha256: string }>
}

const filesKey = (files: Said['files']): string => JSON.stringify(files.map(({ path, sha256 }) => `${path} ${sha256}`).sort())

const facts = (): EarlyFacts | undefined => (globalThis as unknown as RealmGlobal)[RUNTIME_GLOBAL]?.env.early

/** A Worker taken from the boot. `failed`: its script failed before `watched` had it, so it runs nothing. */
interface Taken { readonly worker: Worker, failed: boolean }

/** The boot's Worker, where it was told of exactly this start: it is this start's then, and nobody else's, and is heard. */
function takeEarly (said: Said): Taken | undefined {
  const early = facts()
  const told = early?.told
  if (early?.worker === undefined || told === undefined) return undefined
  const { held, files } = told
  const same = held.key === said.sha256 && held.path === said.path && held.args.every((arg, at) => said.args[at] === arg) &&
    held.preopens['.'] === said.cwd && sameEnv(held.env, said.env) && JSON.stringify(held.pipes ?? []) === JSON.stringify(said.pipes) &&
    filesKey(files) === filesKey(said.files)
  if (!same) return undefined
  const taken = { worker: early.worker, failed: false }
  delete early.worker
  // The boot's listener leaves a Worker that was taken alone, so from here on the start hears it.
  taken.worker.onerror = (event) => {
    event.preventDefault?.()
    taken.failed = true
  }
  return taken
}

// ---- The Worker's messages

/** `kernel` as `ChildProcess` reads it, with a refused start said as Node says it and what the Worker compiled kept. */
function watched (kernel: Worker, refused: (why: string, code?: string) => WireError, kept: (prepared: Prepared) => void): Worker {
  let running = false
  const made = {
    onmessage: null as ((event: { data: FromWorker }) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage: (message: ToWorker, transfer: Transferable[] = []) => { kernel.postMessage(message, transfer) },
    terminate: () => { kernel.terminate() }
  }
  kernel.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === 'started') {
      running = true
      if (data.prepared !== undefined) kept(data.prepared)
    }
    made.onmessage?.({ data: data.type === 'failed' ? { type: 'failed', error: refused(data.error.message, data.error.code) } : data })
  }
  kernel.onerror = (event: ErrorEvent) => {
    if (running) { made.onerror?.(event); return }
    event.preventDefault?.()
    made.onmessage?.({ data: { type: 'failed', error: refused(event.message ?? 'its Worker failed to start') } })
  }
  return made as unknown as Worker
}

// ---- The start

const inWorker = (): boolean => {
  const scope = (globalThis as { WorkerGlobalScope?: abstract new () => object }).WorkerGlobalScope
  return typeof scope === 'function' && globalThis instanceof scope
}

export function startInPage (child: ChildProcess, inPage: InPageOption, request: ProgramRequest, shell: unknown): void {
  if (inWorker()) {
    child.fail(refuseShim('child_process.spawn options.inPage', 'not-applicable', 'a program runs in a page of the site, and a forked child or a worker_threads.Worker is none: spawn it from the page'))
  } else if (shell !== undefined && shell !== false && shell !== '') {
    child.fail(refuseShim('child_process.spawn options.shell', 'not-applicable', 'inPage runs one program of the site, and no shell'))
  } else void start(child, inPage, request)
}

async function start (child: ChildProcess, { sha256, files = [], ahead = false }: InPageOption, request: ProgramRequest): Promise<void> {
  const { command, args, cwd } = request
  if (typeof SharedArrayBuffer === 'undefined' || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false) {
    child.fail(startError(request, new Refusal(NOT_ISOLATED, 'unavailable')))
    return
  }
  const asked = await programRequest(child, request)
  if (asked === undefined || child.stopped) return
  const { env, preopens, extra } = asked

  const origin = originOf() ?? ''
  const [url] = programUrls(command, origin)
  if (url === undefined) { child.fail(spawnError('EACCES', command, args, 'a program must come from the app\'s own origin')); return }
  const path = new URL(url).pathname
  const served = files.map((file) => ({ ...file, inside: file.path.slice(VIRTUAL_ROOT.length + 1) }))

  // Taken before anything of the site is waited for, so that the first start that says the same is the one that has it.
  const early = takeEarly({ path, sha256, args: child.spawnargs, env, cwd, pipes: extra.pipes ?? [], files: served.map((file) => ({ path: file.inside, sha256: file.sha256 })) })
  let kernel = early?.worker
  const key = `${url}\n${sha256}`
  const kept: Kept = programs.get(key) ?? {}
  programs.set(key, kept)

  const refused = (why: string, code?: string): WireError => {
    const error = startError(request, new Refusal(why, code === 'ENOMEM' ? 'limit' : 'unavailable'))
    const { message, orivonCode, errno, syscall } = error as Error & { orivonCode: string, errno: number, syscall: string }
    return { name: 'Error', message, code: 'ENOENT', errno, syscall, path: command, spawnargs: args, orivonCode }
  }

  /** What a Worker of this page's own is handed; one the boot started has read it itself. */
  const read = async (): Promise<[Uint8Array, ServedFile[]]> => {
    const program = kept.bytes ??= programBytes(url, sha256, command).catch((error: unknown) => { kept.bytes = undefined; throw error })
    // A file that is the program itself (a `bin/java` that programs start again) is the program's bytes.
    const bytesOf = async (file: InPageFile): Promise<Uint8Array> => file.sha256 === sha256
      ? await program
      : await once(fileBytes, `${file.url}\n${file.sha256}`, async () => shareBytes(await checked(new URL(file.url, origin).href, file.sha256, file.path)))
    return await Promise.all([program, Promise.all(served.map(async (file): Promise<ServedFile> => ({ path: file.inside, bytes: await bytesOf(file) })))])
  }

  let used = false
  await launchChild(
    child,
    `child_process ${command}`,
    { type: 'spawn', command, args: child.spawnargs, env, preopens, ...extra },
    async () => {
      try {
        // Without it the page has no program to hand over, and says so before a Worker is made.
        const orivon = getOrivon()
        // Only where nothing of the program is held yet: a later start has its module, and would compile it anew.
        const byWorker = early === undefined && ahead && kept.bytes === undefined && kept.prepared === undefined
        const [first, resources] = await Promise.all([early === undefined && !byWorker ? read() : undefined, familyResources(orivon)])
        let own = first
        // The app's source tree is virtual, so its folder is made before the program stands in it. A site with no grant
        // of its files starts all the same, and its file calls say so.
        if (cwd.startsWith(`${VIRTUAL_ROOT}/`)) await orivon.fs.mkdir(cwd.slice(VIRTUAL_ROOT.length + 1), { recursive: true }).catch(() => {})
        // A taken Worker whose script has failed would never answer: this start goes anew, in a Worker of its own.
        if (early?.failed === true) {
          kernel?.terminate()
          kernel = undefined
          own = await read()
        }
        const taken = own === undefined
        if (kernel === undefined) await loadChildRuntime(true)
        kernel ??= createChildWorker(`child_process ${command}`, true)
        // The Worker's address is a blob:, so it takes no path of the site.
        if (byWorker) kernel.postMessage({ type: 'prepare', url, files: served.map((file) => ({ url: new URL(file.url, origin).href, sha256: file.sha256, path: file.inside })) })
        const { prepared } = kept
        const [bytes, files] = own ?? [undefined, []]
        const program = bytes === undefined
          ? { kind: 'threaded' as const, key: sha256, path }
          : { kind: 'threaded' as const, bytes, path, ...(prepared === undefined ? {} : { prepared }) }
        return {
          type: 'spawn',
          program,
          args: child.spawnargs,
          env,
          preopens,
          ...extra,
          resources,
          returnPrepared: prepared === undefined,
          files,
          ...(taken ? { filesAhead: true as const } : {})
        }
      } catch (error) {
        throw startError(request, error)
      }
    },
    [],
    false,
    () => {
      used = true
      return watched(kernel as Worker, refused, (prepared) => { kept.prepared = prepared })
    },
    false,
    true
  )
  // Ended before it was asked to run, or refused: a Worker that has the program would run on.
  if (!used) kernel?.terminate()
}
