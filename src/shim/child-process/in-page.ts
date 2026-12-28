// `spawn` with `inPage`: a WebAssembly program of the site's own, run in this page on the host this package carries and
// ended with it. Its Worker is the small one of a WASIX program's kernel (../worker/launch.ts), and it speaks to
// the same `ChildProcess` as any child. The program is fetched and checked once, and compiled by the first start's Worker,
// so this page's thread neither compiles nor rewrites it. Where the boot of a built app started it ahead
// (../../shim-electron/program-step.ts), a start that says the same takes that Worker.

import { atMost } from './at-most.js'
import { RUNTIME_GLOBAL, type EarlyFacts, type RealmGlobal } from '../../shim-electron/seams.js'
import { invalidOption } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { getOrivon } from '../orivon-global.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { aheadOption, filesOption, packsOption, type InPageFile, type InPagePack } from './in-page-files.js'
// Through the folder's name, which the runtime's build resolves to its own launcher (worker/launch-self.ts).
import { createChildWorker, loadChildRuntime } from '../worker/launch.js'
import { needsWindowPart } from '../worker/window-part.js'
import type { FromWorker, LaterFile, ServedFile, ToWorker, WireError } from '../worker/protocol.js'
import { sameEnv } from '../worker/same-env.js'
import { familyResources } from '../wasix/kernel/family-resources.js'
import { digestOf, type Prepared } from '../wasix/kernel/programs/prepare.js'
import { isRunnable } from '../wasix/kernel/programs/runnable.js'
import { placedFunctions } from '../wasix/casts-table.js'
import { readModuleInfo } from '../wasix/module-info.js'
import { shareBytes } from '../wasix/shared-bytes.js'
import type { ChildProcess } from './child.js'
import { devicesOption } from './in-page-devices.js'
import { socketsOption } from './in-page-sockets.js'
import type { PageDevice } from '../wasix/kernel/input/protocol.js'
import type { PageSocket } from '../wasix/kernel/sockets/page-protocol.js'
import { programUrls, spawnError } from './program.js'
import { threadedProgram } from './program-threaded.js'
import { launchChild } from './spawn.js'
import { programRequest, type ProgramRequest } from './start-program.js'

export interface InPageOption {
  /** The SHA-256 of the program's bytes, in hex: nothing else is run. */
  readonly sha256: string
  /** Files of the site the program sees among the app's, read-only, each checked before a byte of it is given. */
  readonly files?: readonly InPageFile[]
  /** Files of the site that carry files of `files`, each named by their `in.pack`. */
  readonly packs?: readonly InPagePack[]
  /**
   * `true` is for the page's first start of this program: the Worker reads the program and the files itself, compiling the
   * program as it comes, and the page holds no copy. Meant for a program started once, with large files. A list says which of
   * the files with a `size`, or packs, to fetch before the program asks, as `path` or `path#piece`.
   */
  readonly ahead?: boolean | readonly string[]
  /** Unix socket paths the page serves the program, each over a MessagePort (../wasix/kernel/sockets/page-protocol.ts). */
  readonly sockets?: readonly PageSocket[]
  /** Where the site serves a gzip copy of the program, taken where the server does not compress the program itself. */
  readonly gzip?: string
  /** The site serves the gzip copy alone, so the program itself is never asked for. */
  readonly gzipOnly?: boolean
  /** Input devices the page feeds, each over a MessagePort (../wasix/kernel/input/protocol.ts). */
  readonly devices?: readonly PageDevice[]
}

const HEX = /^[0-9a-f]{64}$/
const ANOTHER_FILE = 'is not the file asked for: its SHA-256 differs'
const NOT_ISOLATED = 'a program with threads shares memory between them, which needs the site to be cross-origin isolated: declare "crossOriginIsolated": true in the app\'s manifest'
const NOT_WASIX = 'is not a WASIX program, which is what inPage runs'
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]

const originOf = (): string | undefined => (globalThis as { location?: { origin?: string } }).location?.origin

/** `inPage`, checked as Node checks its own options, at the call. */
export function inPageOption (value: unknown): InPageOption | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw invalidOption('inPage', 'of type object', value)
  const { sha256, files: listed, packs: bundled, ahead: wanted, sockets: given, devices: fed, gzip, gzipOnly } = value as Record<string, unknown>
  if (typeof sha256 !== 'string' || !HEX.test(sha256)) throw invalidOption('inPage.sha256', 'a SHA-256 in hex, lower case', sha256)
  const sockets = socketsOption(given)
  const devices = devicesOption(fed)
  if (gzip !== undefined && typeof gzip !== 'string') throw invalidOption('inPage.gzip', 'of type string', gzip)
  if (gzipOnly !== undefined && typeof gzipOnly !== 'boolean') throw invalidOption('inPage.gzipOnly', 'of type boolean', gzipOnly)
  if (gzipOnly === true && gzip === undefined) throw invalidOption('inPage.gzip', 'of type string where gzipOnly is true', gzip)
  const packs = packsOption(bundled)
  const files = filesOption(listed, packs)
  const ahead = aheadOption(wanted)
  return {
    sha256,
    ...(files === undefined ? {} : { files }),
    ...(packs === undefined ? {} : { packs }),
    ...(ahead === undefined ? {} : { ahead }),
    ...(sockets === undefined ? {} : { sockets }),
    ...(devices === undefined ? {} : { devices }),
    ...(gzip === undefined ? {} : { gzip }),
    ...(gzipOnly === true ? { gzipOnly } : {})
  }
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

/** How many of a program's files are fetched at once. */
const FILES_AT_ONCE = 32

const programs = new Map<string, Kept>()
const fileBytes = new Map<string, Promise<Uint8Array>>()

/** A gzip copy's answer, unpacked as it arrives. A server that names the encoding has had the browser unpack it already. */
async function unpacked (copy: Response): Promise<Response> {
  if (!copy.ok || copy.body === null || copy.headers.has('content-encoding')) return copy
  if (typeof DecompressionStream === 'undefined') throw new Error('this browser unpacks no gzip copy')
  return new Response(copy.body.pipeThrough(new DecompressionStream('gzip')), { headers: { 'content-type': 'application/wasm' } })
}

/** The gzip copy at `url` in place of an answer the server did not compress; else that answer. */
async function lighter (plain: Response, url: string | undefined): Promise<Response> {
  if (url === undefined || !plain.ok || plain.headers.has('content-encoding') || typeof DecompressionStream === 'undefined') return plain
  const copy = await fetch(url).catch(() => undefined)
  if (copy?.ok !== true || copy.body === null) return plain
  void plain.body?.cancel().catch(() => {})
  return await unpacked(copy)
}

/**
 * What the browser keeps is used with no request, and asked of the server again, with no gzip copy, where it is not the
 * file. `seen` is given the answer itself, to read beside this, which then reads a copy. With `only` the site serves
 * the gzip copy and nothing at `url`.
 */
async function checked (url: string, sha256: string, what: string, seen?: (response: Response) => void, gzip?: string, only = false): Promise<Uint8Array> {
  let why = ''
  for (const cache of ['force-cache', 'reload'] as const) {
    let response: Response
    try {
      response = only
        ? await unpacked(await fetch(gzip as string, { cache }))
        : await lighter(await fetch(url, { cache }), cache === 'reload' ? undefined : gzip)
    } catch (error) {
      throw new Refusal(`${what} could not be read: ${String((error as Error | undefined)?.message ?? error)}`, 'unavailable')
    }
    if (!response.ok) { why = `could not be read: the site answered ${String(response.status)}`; continue }
    const body = seen === undefined ? response : response.clone()
    seen?.(response)
    const bytes = await body.arrayBuffer().then((read) => new Uint8Array(read), (error: unknown) => {
      why = `could not be read: ${String((error as Error | undefined)?.message ?? error)}`
    })
    if (bytes === undefined) continue
    if (await digestOf(bytes) === sha256) return bytes
    why = ANOTHER_FILE
  }
  throw new Refusal(`${what} ${why}`, 'unavailable')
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

/** Whether the answer begins with the mark of a program published rewritten (runnable.ts). */
async function startsRunnable (response: Response): Promise<boolean> {
  const reader = response.body?.getReader()
  if (reader === undefined) return false
  let head = new Uint8Array(0)
  while (head.length < 32) {
    const { done, value } = await reader.read()
    if (done) break
    head = Uint8Array.from([...head, ...value.subarray(0, 32)])
  }
  void reader.cancel().catch(() => {})
  return isRunnable(head)
}

/** The answer compiled as it arrives, where it is one to run as it is; an answer that cannot be is left to the Worker. */
async function compiledAsItComes (response: Response): Promise<WebAssembly.Module | undefined> {
  if (await startsRunnable(response.clone())) return await WebAssembly.compileStreaming(response)
  void response.body?.cancel().catch(() => {})
  return undefined
}

/** The program's bytes, checked: a WASIX one, or a refusal. One published rewritten is compiled into `kept` as it arrives, which is what lets the browser keep its compiled code for the next visit. */
async function programBytes (url: string, sha256: string, command: string, kept: Kept, gzip?: string, only?: boolean): Promise<Uint8Array> {
  let streamed: Promise<WebAssembly.Module | undefined> | undefined
  const bytes = await checked(url, sha256, command, (response) => {
    if (kept.prepared === undefined) streamed = compiledAsItComes(response).catch(() => undefined)
  }, gzip, only)
  if (!WASM_MAGIC.every((byte, at) => bytes[at] === byte) || threadedProgram(url, bytes) === undefined) throw new Refusal(`${command} ${NOT_WASIX}`)
  const module = await streamed
  if (module !== undefined) {
    const info = readModuleInfo(bytes)
    kept.prepared = { key: sha256, module, info: { ...info, table: placedFunctions(bytes, info) }, casts: true, checksLoops: false }
  }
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
  } else if (shell) {
    child.fail(refuseShim('child_process.spawn options.shell', 'not-applicable', 'inPage runs one program of the site, and no shell'))
  } else void start(child, inPage, request)
}

async function start (child: ChildProcess, { sha256, files = [], packs = [], ahead, sockets, devices, gzip, gzipOnly }: InPageOption, request: ProgramRequest): Promise<void> {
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
  const inside = (path: string): string => path.slice(VIRTUAL_ROOT.length + 1)
  const whole = (at: string): string => new URL(at, origin).href
  const served = files.flatMap((file) => file.size === undefined ? [{ url: file.url as string, sha256: file.sha256, path: file.path, inside: inside(file.path) }] : [])
  const laterFile = ({ path: at, url: from, size, pieces, in: _, ...file }: InPageFile & { readonly size: number }): LaterFile => ({
    ...file,
    path: inside(at),
    size,
    ...(from === undefined ? {} : { url: whole(from) }),
    ...(pieces === undefined ? {} : { pieces: { size: pieces.size, parts: pieces.parts.map((part) => ({ url: whole(part.url), sha256: part.sha256 })) } })
  })
  // One object for each pack: the files in it share it, and the message to the Worker copies it once.
  const carriers = new Map(packs.map((pack) => [pack.path, laterFile(pack)]))
  const later = files.flatMap((file): LaterFile[] => {
    if (file.size === undefined) return []
    const made = laterFile(file as InPageFile & { readonly size: number })
    return [file.in === undefined ? made : { ...made, in: { pack: carriers.get(file.in.pack) as LaterFile, offset: file.in.offset } }]
  })

  const list = typeof ahead === 'object' ? ahead : undefined

  const window = needsWindowPart({ sockets, devices, env, ...(later.length === 0 ? {} : { later }) })
  // Taken before anything of the site is waited for, so that the first start that says the same is the one that has it.
  // The boot's Worker has the kernel alone, so a start that needs more takes one of its own.
  const early = window ? undefined : takeEarly({ path, sha256, args: child.spawnargs, env, cwd, pipes: extra.pipes ?? [], files: files.map((file) => ({ path: inside(file.path), sha256: file.sha256 })) })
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
    const program = kept.bytes ??= programBytes(url, sha256, command, kept, gzip === undefined ? undefined : new URL(gzip, origin).href, gzipOnly).catch((error: unknown) => { kept.bytes = undefined; throw error })
    // A file that is the program itself (a `bin/java` that programs start again) is the program's bytes.
    const bytesOf = async (file: (typeof served)[number]): Promise<Uint8Array> => file.sha256 === sha256
      ? await program
      : await once(fileBytes, `${file.url}\n${file.sha256}`, async () => shareBytes(await checked(new URL(file.url, origin).href, file.sha256, file.path)))
    return await Promise.all([program, atMost(FILES_AT_ONCE, served, async (file): Promise<ServedFile> => ({ path: file.inside, bytes: await bytesOf(file) }))])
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
        // Only where nothing of the program is held yet: a later start has its module, and would compile it anew. The Worker
        // reads the program as the server sends it, so one with a gzip copy is the page's to read.
        const byWorker = early === undefined && ahead === true && gzip === undefined && kept.bytes === undefined && kept.prepared === undefined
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
        if (kernel === undefined) await loadChildRuntime(true, window)
        kernel ??= createChildWorker(`child_process ${command}`, true, window)
        // The Worker's address is a blob:, so it takes no path of the site.
        if (byWorker) kernel.postMessage({ type: 'prepare', url, files: served.map((file) => ({ url: whole(file.url), sha256: file.sha256, path: file.inside })) })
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
          ...(later.length === 0 ? {} : { later, ...(carriers.size === 0 ? {} : { packs: [...carriers.values()] }), ...(list === undefined ? {} : { ahead: list.map(inside) }) }),
          returnPrepared: prepared === undefined,
          files,
          ...(sockets === undefined ? {} : { sockets }),
          ...(devices === undefined ? {} : { devices }),
          ...(taken ? { filesAhead: true as const } : {})
        }
      } catch (error) {
        throw startError(request, error)
      }
    },
    [...(sockets ?? []), ...(devices ?? [])].map(({ port }) => port),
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
