// Runs a program on this host in plain Node, for the tests and for scripts/wasix-run.mjs: the kernel in this thread, the
// guests in `node:worker_threads` dressed as Web Workers, files through a real folder as `/`, and the network through the
// real loopback adapters.

import { lookup } from 'node:dns/promises'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { Worker } from 'node:worker_threads'
import type { SocketNet } from '../../../wasi-p2/addresses.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { connectViaRealSocket } from '../../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../../tests/support/real-tcp-listen.js'
import { bindViaRealUdp } from '../../../tests/support/real-udp-bridge.js'
import { InputQueue } from '../../kernel/input.js'
import { createKernel, type RunningKernel } from '../../kernel/kernel.js'
import { programOf } from '../../kernel/programs/index.js'
import type { FromGuest, GuestWorker, ToGuest } from '../../messages.js'
import type { ExitStatus, InputSource, TerminalSize } from '../../kernel/types.js'

/** The flags the guests need: stack switching and the exception instructions with `exnref`. */
export function enableEngineFeatures (): void {
  setFlagsFromString('--experimental-wasm-jspi')
  setFlagsFromString('--experimental-wasm-exnref')
}

/** What a guest's script expects of a Web Worker, over Node's. */
const DRESSED = `const { parentPort } = require('node:worker_threads')
globalThis.self = { postMessage: (m) => parentPort.postMessage(m), set onmessage (f) { parentPort.on('message', (data) => f({ data })) } }
`

export function guestFile (source: string): string {
  const folder = join(tmpdir(), 'orivon-wasix-guest')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${createHash('sha256').update(source).digest('hex').slice(0, 16)}.cjs`)
  if (existsSync(file)) return file
  // Renamed into place: another process starting a Worker from it never reads half of it.
  const writing = `${file}.${process.pid}`
  writeFileSync(writing, DRESSED + source)
  try {
    renameSync(writing, file)
  } catch (error) {
    // Windows refuses while a Worker reads the one another process has just put there, which is the same.
    rmSync(writing, { force: true })
    if (!existsSync(file)) throw error
  }
  return file
}

export class NodeGuestWorker implements GuestWorker {
  onmessage: ((event: { readonly data: FromGuest }) => void) | null = null
  onerror: ((event: { readonly message?: string }) => void) | null = null
  readonly #worker: Worker

  constructor (file: string) {
    this.#worker = new Worker(file)
    this.#worker.on('message', (data: FromGuest) => { this.onmessage?.({ data }) })
    this.#worker.on('error', (error) => { this.onerror?.({ message: String(error.stack ?? error) }) })
  }

  postMessage (message: ToGuest): void { this.#worker.postMessage(message) }
  terminate (): void { void this.#worker.terminate() }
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
  /** The script of a guest's Worker, as guest-bundle.mjs builds it. */
  readonly guestSource: string
  /** argv, `argv[0]` included. */
  readonly args?: readonly string[]
  /** `KEY=value`. */
  readonly env?: readonly string[]
  readonly cwd?: string
  /** Files the program finds, by path under `/`; ignored with `dir`. */
  readonly files?: Readonly<Record<string, string | Uint8Array>>
  /** A folder to be `/`; a new empty one otherwise, removed after. */
  readonly dir?: string
  /** A folder `loadProgram` reads from, as the site's own files; `dir` by default. */
  readonly serve?: string
  readonly stdin?: string | Uint8Array | InputSource
  readonly stdout?: (data: Uint8Array) => void | Promise<void>
  readonly stderr?: (data: Uint8Array) => void | Promise<void>
  readonly pid?: number
  readonly terminal?: TerminalSize
  readonly net?: boolean
  /** The namespace the kernel compiles and makes memory with; a test passes one that runs out of memory. */
  readonly wasm?: typeof WebAssembly
  /** orivon.net as the site holds it, instead of this computer's: a test refuses what a site was not granted. */
  readonly socketNet?: SocketNet
  readonly trace?: (line: string) => void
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

export { InputQueue }

export async function runProgram (bytes: Uint8Array, options: RunOptions): Promise<RunResult> {
  enableEngineFeatures()
  const temporary = options.dir === undefined ? mkdtempSync(join(tmpdir(), 'orivon-wasix-root-')) : undefined
  const root = resolve(options.dir ?? temporary as string)
  for (const [name, content] of temporary === undefined ? [] : Object.entries(options.files ?? {})) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  const served = resolve(options.serve ?? root)
  const written: Record<'stdout' | 'stderr', Uint8Array[]> = { stdout: [], stderr: [] }
  const sink = (name: 'stdout' | 'stderr') => options[name] ?? ((data: Uint8Array) => { written[name].push(data) })
  const guest = guestFile(options.guestSource)
  const disk = await createRealDiskFs(root)
  const kernel = createKernel({
    fs: disk.orivon.fs,
    net: options.net === false ? undefined : options.socketNet ?? realNet(),
    createWorker: () => new NodeGuestWorker(guest),
    fetchFile: async (path) => {
      const file = resolve(served, `.${path}`)
      if (file !== served && !file.startsWith(served + sep)) return undefined
      try { return new Uint8Array(readFileSync(file)) } catch { return undefined }
    },
    input: inputOf(options.stdin),
    output: sink('stdout'),
    errors: sink('stderr'),
    terminal: options.terminal,
    pid: options.pid ?? 1,
    wasm: options.wasm ?? WebAssembly,
    ...(options.trace === undefined ? {} : { trace: options.trace })
  })
  try {
    const program = await programOf(kernel, '/program.wasm', bytes)
    kernel.run(program, options.args ?? ['program.wasm'], options.env ?? [], options.cwd ?? '/')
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
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true })
  }
}
