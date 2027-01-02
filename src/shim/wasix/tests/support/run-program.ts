// Runs a program on this host in plain Node, for the tests and for scripts/wasix-run.mjs: the kernel in this thread, the
// guests in `node:worker_threads` dressed as Web Workers, files through a real folder as `/`, and the network through the
// real loopback adapters.

import { lookup } from 'node:dns/promises'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { Orivon } from '../../../../contracts/capability-api.js'
import type { SocketNet } from '../../../wasi-p2/addresses.js'
import { asksForNullChecks } from '../../arena/null-checks.js'
import { asksForCasts } from '../../call-casts.js'
import { asksForPreemption } from '../../preempt-checks.js'
import { useLinkFs } from '../../../fs/link-store.js'
import { refresh } from '../../../fs/links.js'
import { markPrograms } from './executable.js'
import { pastHeldByNode } from './past-held.js'
import { memberNet } from './member-net.js'
import { confined } from '../../../tests/support/confined.js'
import { foldingDisk } from '../../../tests/support/folding-disk.js'
import { windowsRules } from '../../../tests/support/windows-host.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { connectViaRealSocket } from '../../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../../tests/support/real-tcp-listen.js'
import { bindViaRealUdp } from '../../../tests/support/real-udp-bridge.js'
import { InputQueue } from '../../kernel/input.js'
import { createKernel, type RunningKernel } from '../../kernel/kernel.js'
import { Brought } from '../../kernel/vfs/made/brought.js'
import { servedFilesFs } from '../../../worker/served-files-fs.js'
import { keepProgram, programOf, readFromItsPath } from '../../kernel/programs/index.js'
import type { Prepared } from '../../kernel/programs/prepare.js'
import type { FromGuest, GuestWorker, ToGuest } from '../../messages.js'
import type { ExitStatus, InputSource, KernelOptions, TerminalSize } from '../../kernel/types.js'

/** The flags the guests need: stack switching and the exception instructions with `exnref`. */
export function enableEngineFeatures (): void {
  setFlagsFromString('--experimental-wasm-jspi')
  setFlagsFromString('--experimental-wasm-exnref')
}

/**
 * What a guest's script expects of a Web Worker, over Node's. A line it prints is written at once, as a browser's is:
 * Node's own console hands a Worker's lines over one at a time as its events run, and a program at work runs none.
 */
const DRESSED = `const { parentPort } = require('node:worker_threads')
const { warn } = console
console.warn = (line) => { try { require('node:fs').writeSync(2, line + '\\n') } catch { warn(line) } }
globalThis.self = { postMessage: (m) => parentPort.postMessage(m), set onmessage (f) { parentPort.on('message', (data) => f({ data })) } }
`

/** The files this process has written guests' scripts to, by their content, in a folder of its own. */
const written = new Map<string, string>()
let scripts: string | undefined

/**
 * A file holding a guest's script, for a Worker started by path. The folder is made for this process alone: whoever could
 * write at a name known beforehand would choose what the Worker runs.
 */
export function guestFile (source: string): string {
  let file = written.get(source)
  if (file !== undefined && existsSync(file)) return file
  if (scripts === undefined || !existsSync(scripts)) {
    const made = scripts = mkdtempSync(join(tmpdir(), 'orivon-wasix-guest-'))
    process.once('exit', () => { pastHeldByNode(() => { rmSync(made, { recursive: true, force: true }) }) })
  }
  file = join(scripts, `${createHash('sha256').update(source).digest('hex').slice(0, 16)}.cjs`)
  writeFileSync(file, DRESSED + source)
  written.set(source, file)
  return file
}

/**
 * The engine's stack for a thread's calls, in MiB. Windows takes the whole of it from the computer for each thread as it starts, so
 * a program with a hundred threads needs a hundred times this there; elsewhere only what is used counts.
 */
export const ENGINE_STACK_MB = 8

export class NodeGuestWorker implements GuestWorker {
  onmessage: ((event: { readonly data: FromGuest }) => void) | null = null
  onerror: ((event: { readonly message?: string }) => void) | null = null
  readonly #worker: Worker
  /** False once it has been terminated or has left by itself. */
  alive = true
  /** What the Worker posts is heard so much later, and never once it was ended, as in a browser. */
  lateMs = 0
  #ended = false

  /** A Worker of the script `source` itself: no file another could have put in its place. */
  static of (source: string, deepStack = true, stackMb = ENGINE_STACK_MB): NodeGuestWorker {
    return new NodeGuestWorker(DRESSED + source, deepStack, stackMb, true)
  }

  /** `script`: a file's path (guestFile), or the script itself with `text`. */
  constructor (script: string, deepStack = true, stackMb = ENGINE_STACK_MB, text = false) {
    // No environment: the script reads none, and copying a long one takes this thread some milliseconds for each Worker.
    this.#worker = new Worker(script, { env: {}, eval: text, ...(deepStack ? { resourceLimits: { stackSizeMb: stackMb } } : {}) })
    this.#worker.on('exit', () => { this.alive = false })
    this.#worker.on('message', (data: FromGuest) => {
      if (this.lateMs === 0) this.onmessage?.({ data })
      else setTimeout(() => { if (!this.#ended) this.onmessage?.({ data }) }, this.lateMs)
    })
    this.#worker.on('error', (error) => { this.onerror?.({ message: String(error.stack ?? error) }) })
  }

  postMessage (message: ToGuest): void { this.#worker.postMessage(message) }
  terminate (): void { this.#ended = true; void this.#worker.terminate() }
}

function isSameFile (one: string, other: string): boolean {
  try { return realpathSync(one) === realpathSync(other) } catch { return false }
}

/**
 * orivon.net over this computer's sockets, loopback for listening. A listener or a UDP socket asked for the network
 * scope still reports every interface, as the broker does.
 */
function realNet (): SocketNet {
  const listen = listenViaRealSocket()
  const udpBind = bindViaRealUdp()
  const reporting = <T extends { readonly localAddress: string }>(handle: T, scope: string | undefined): T =>
    scope === 'network' ? Object.assign(Object.create(handle) as T, { localAddress: '0.0.0.0' }) : handle
  return {
    connect: connectViaRealSocket() as unknown as SocketNet['connect'],
    listen: async ({ port, scope = 'local' }) => reporting(await listen({ port, scope }), scope),
    udpBind: async ({ port, scope = 'local' }) => reporting(await udpBind({ port, scope }), scope),
    lookup: async ({ hostname }) => (await lookup(hostname, { all: true })).map(({ address, family }) => ({ address, family: family === 6 ? 'IPv6' as const : 'IPv4' as const }))
  }
}

export interface RunOptions {
  /** False where the Worker must give memory back as one without limits of its own does: the deep engine stack delays it. */
  readonly deepStack?: boolean
  /** The engine's stack of each thread in MiB, ENGINE_STACK_MB without it: a program that recurses deeper asks for more. */
  readonly engineStackMb?: number
  /** The script of a guest's Worker, as guest-bundle.mjs builds it. */
  readonly guestSource: string
  /** argv, `argv[0]` included. */
  readonly args?: readonly string[]
  /** `KEY=value`. */
  readonly env?: readonly string[]
  readonly cwd?: string
  /** The path the program has, `/program.wasm` without one: what `/proc/self/exe` names, and what it can run again. */
  readonly path?: string
  /** The file the program was read from, where that is known. */
  readonly readFrom?: string | undefined
  /** Files the program finds, by path under `/`; ignored with `dir`. */
  readonly files?: Readonly<Record<string, string | Uint8Array>>
  /** A folder to be `/`; a new empty one otherwise, removed after. */
  readonly dir?: string
  /** `dir` is used as it stands: its programs are not looked for and marked as ones that may run. For a folder too large to read through. */
  readonly unmarked?: boolean
  /** A folder `loadProgram` reads from, as the site's own files; `dir` by default. */
  readonly serve?: string
  /** Files the site serves with the program, by path: below `/usr/` its own, any other among the app's (child-process/in-page-option.ts). */
  readonly ship?: Readonly<Record<string, Uint8Array>>
  readonly stdin?: string | Uint8Array | InputSource
  readonly stdout?: (data: Uint8Array) => void | Promise<void>
  readonly stderr?: (data: Uint8Array) => void | Promise<void>
  /**
   * What stands at descriptors 0, 1 and 2, as preview1's filetypes: a program tells a file, a device and a pipe apart, as
   * Node.js does to choose how it writes. Pipes where not said.
   */
  readonly standardTypes?: ReadonlyArray<number | undefined>
  readonly pid?: number
  readonly parentPid?: number
  readonly terminal?: TerminalSize
  readonly net?: boolean
  /** A browser with the newer members of `orivon.net` (member-net.ts). */
  readonly members?: boolean
  /** Its `resolve` asks this computer's name servers, not a table of records. */
  readonly realNames?: boolean
  /** What a thread's Worker posts comes so many milliseconds late, as on a busy computer; what goes by shared memory does not. */
  readonly messagesLateMs?: number
  /** The namespace the kernel compiles and makes memory with; a test passes one that runs out of memory. */
  readonly wasm?: typeof WebAssembly
  /** orivon.net as the site holds it, instead of this computer's: a test refuses what a site was not granted. */
  readonly socketNet?: SocketNet
  readonly trace?: (line: string) => void
  readonly counted?: (name: string) => void
  readonly stalled?: KernelOptions['stalled']
  /** The Web Locks the kernel holds file locks under; this process's own otherwise. */
  readonly locks?: KernelOptions['locks']
  /** Gives the program a stream to the caller at descriptor 3: `kernel.ipc` in `onStart`. */
  readonly ipc?: boolean
  /** Told of the changes made to the files outside the family, as the site's page tells them. */
  readonly watch?: KernelOptions['watch']
  /** What the computer is, instead of what this one says. */
  readonly machine?: KernelOptions['machine']
  /** orivon.fs as the kernel gets it, given the disk's own: a test counts the calls, or changes a file between two. */
  readonly over?: (fs: Orivon['fs']) => Orivon['fs']
  /** The disk answers at once, where a test wants answers that come later, as a browser's do. */
  readonly quickDisk?: boolean
  /** The disk takes `A` for `a`, as that system's does, and the browser is on that system. */
  readonly folds?: 'windows' | 'macos'
  /** How often what is stored in a mapped file reaches the file by itself, in milliseconds. */
  readonly writeBackMs?: number
  /** What the family may hold, as the page reads it from the site's grants. */
  readonly resources?: KernelOptions['resources']
  /** Unix socket paths served to the program, as the page serves them. */
  readonly sockets?: KernelOptions['sockets']
  readonly devices?: KernelOptions['devices']
  /** False for a site that serves none of the files the package carries. */
  readonly packaged?: boolean
  /** What `prepareProgram` made of the same bytes: many runs of one program in one process then share its compiled code. */
  readonly prepared?: Prepared
  /** Told of each guest Worker the kernel starts. */
  readonly onWorker?: (worker: GuestWorker) => void
  /** Called once the program has started, to act on it while it runs. */
  readonly onStart?: (kernel: RunningKernel) => void
}

export interface RunResult {
  readonly code: number | null
  readonly signal: number | null
  /** What the program wrote, when `stdout` or `stderr` was not given. */
  readonly stdout: string
  readonly stderr: string
}

function inputOf (stdin: RunOptions['stdin']): InputSource {
  if (typeof stdin === 'object' && 'take' in stdin) return stdin
  const queue = new InputQueue()
  if (stdin !== undefined) queue.push(typeof stdin === 'string' ? new TextEncoder().encode(stdin) : stdin)
  queue.end()
  return queue
}

/** `RIGHTS_FD_SEEK` and `RIGHTS_FD_TELL`. */
const SEEKS = (1n << 2n) | (1n << 5n)

export { InputQueue }
// The script that runs a program from a shell passes its own terminal's new size on.
export { terminalOf } from '../../kernel/terminal.js'

/** `ORIVON_WASIX_PACKAGED` names the folder where this file is bundled and so cannot name it from its own place. */
const PACKAGED = process.env['ORIVON_WASIX_PACKAGED'] ?? fileURLToPath(new URL('../../programs/', import.meta.url))

function carried (file: string): Uint8Array | undefined {
  try { return new Uint8Array(readFileSync(join(PACKAGED, `${file}.gz`))) } catch { return undefined }
}

/** The disk of a browser on that system, over the files of `root`. */
function foldingBrowser (kind: 'windows' | 'macos', root: string): { readonly orivon: Orivon, readonly leave: () => void } {
  const { navigator } = globalThis
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { platform: kind === 'windows' ? 'Win32' : 'MacIntel', locks: navigator.locks, hardwareConcurrency: navigator.hardwareConcurrency } })
  const { orivon } = foldingDisk(kind, true, root)
  // And Windows moves nothing onto a file that is open.
  if (kind === 'windows') windowsRules(orivon.fs)
  return { orivon, leave: () => {} }
}

export async function runProgram (bytes: Uint8Array, options: RunOptions): Promise<RunResult> {
  enableEngineFeatures()
  const temporary = options.dir === undefined ? mkdtempSync(join(tmpdir(), 'orivon-wasix-root-')) : undefined
  const root = resolve(options.dir ?? temporary as string)
  for (const [name, content] of temporary === undefined ? [] : Object.entries(options.files ?? {})) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  if (options.unmarked !== true) markPrograms(root)
  const served = resolve(options.serve ?? root)
  const written: Record<'stdout' | 'stderr', Uint8Array[]> = { stdout: [], stderr: [] }
  const sink = (name: 'stdout' | 'stderr') => options[name] ?? ((data: Uint8Array) => { written[name].push(data) })
  const disk = options.folds === undefined ? await createRealDiskFs(root, true, options.quickDisk) : foldingBrowser(options.folds, root)
  // The store's listing is read once for a realm, which a page keeps to one site and a test file does not.
  const own = options.over?.(disk.orivon.fs) ?? disk.orivon.fs
  const shipped = Object.entries(options.ship ?? {}).map(([path, bytes]) => ({ path, bytes }))
  const inApp = shipped.filter(({ path }) => !path.startsWith('/'))
  const fs = inApp.length === 0 ? own : servedFilesFs(own as unknown as Parameters<typeof servedFilesFs>[0], inApp, (options.cwd ?? '/').replace(/^\//, '') || '.') as unknown as Orivon['fs']
  useLinkFs(fs)
  await refresh()
  const kernel = createKernel({
    fs,
    ...(options.ship === undefined ? {} : { brought: new Brought(shipped.filter(({ path }) => path.startsWith('/'))) }),
    ...(options.sockets === undefined ? {} : { sockets: options.sockets }),
    ...(options.devices === undefined ? {} : { devices: options.devices }),
    net: options.net === false ? undefined : options.socketNet ?? (options.members === true ? memberNet({ realNames: options.realNames === true }) : realNet()),
    createWorker: () => {
      const worker = NodeGuestWorker.of(options.guestSource, options.deepStack, options.engineStackMb)
      worker.lateMs = options.messagesLateMs ?? 0
      options.onWorker?.(worker)
      return worker
    },
    fetchFile: async (path) => {
      const file = resolve(served, `.${path}`)
      try { return new Uint8Array(readFileSync(confined(served, file))) } catch { return undefined }
    },
    // The files the package carries, as a site that added the plugin serves them; a test passes none with `packaged: false`.
    ...(options.packaged === false ? {} : { packagedFile: async (file: string) => carried(file) }),
    input: inputOf(options.stdin),
    output: sink('stdout'),
    errors: sink('stderr'),
    terminal: options.terminal,
    pid: options.pid ?? 1,
    stackLimit: 8n << 20n,
    ...(options.parentPid === undefined ? {} : { parentPid: options.parentPid }),
    wasm: options.wasm ?? WebAssembly,
    ipc: options.ipc === true,
    casts: asksForCasts(options.env ?? []),
    nullChecks: asksForNullChecks(options.env ?? []),
    preempt: asksForPreemption(options.env ?? [], options.terminal !== undefined),
    ...(options.trace === undefined ? {} : { trace: options.trace }),
    ...(options.counted === undefined ? {} : { counted: options.counted }),
    ...(options.stalled === undefined ? {} : { stalled: options.stalled }),
    ...(options.locks === undefined ? {} : { locks: options.locks }),
    ...(options.watch === undefined ? {} : { watch: options.watch }),
    ...(options.machine === undefined ? {} : { machine: options.machine }),
    ...(options.writeBackMs === undefined ? {} : { writeBackMs: options.writeBackMs }),
    ...(options.resources === undefined ? {} : { resources: options.resources })
  })
  try {
    const program = await programOf(kernel, options.path ?? '/program.wasm', bytes, options.prepared)
    keepProgram(kernel, program.path, bytes)
    if (options.readFrom !== undefined && isSameFile(options.readFrom, join(root, program.path))) await readFromItsPath(kernel, program)
    const first = kernel.run(program, options.args ?? ['program.wasm'], options.env ?? [], options.cwd ?? '/')
    options.standardTypes?.forEach((filetype, fd) => {
      const file = first.fds.get(fd)?.file
      if (filetype === undefined || file === undefined) return
      // A device that may seek is no terminal to the C library.
      const rights = { ...file.rights, base: file.rights.base | SEEKS }
      Object.defineProperties(file, { filetype: { value: filetype }, rights: { value: rights } })
    })
    options.onStart?.(kernel)
    const status: ExitStatus = await kernel.ended
    const text = (parts: Uint8Array[]): string => Buffer.concat(parts).toString()
    return {
      code: 'code' in status ? status.code : null,
      signal: 'signal' in status ? status.signal : null,
      stdout: text(written.stdout),
      stderr: text(written.stderr)
    }
  } catch (error) {
    kernel.close()
    throw error
  } finally {
    disk.leave()
    if (temporary !== undefined) pastHeldByNode(() => { rmSync(temporary, { recursive: true, force: true }) })
  }
}
