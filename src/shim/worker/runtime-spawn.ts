// Inside the Worker: runs a WASI program the page compiled over the WASI
// host, or a component's jco output over the WASI 0.2 host, with its file and
// socket calls going to the page's orivon and its stdio to the page's
// ChildProcess streams.

import type { Orivon, OrivonNet } from '../../contracts/capability-api.js'
import { setOrivon } from '../orivon-global.js'
import { createWasiHost, type WasiFs } from '../wasi/host.js'
import { runCommand, suspendingImports } from '../wasi/instantiate.js'
import type { StdinSource } from '../wasi/stdio.js'
import { WasiTerminated } from '../wasi/termination.js'
import { socketNetOf } from '../wasi-p2/addresses.js'
import { componentImports } from '../wasi-p2/imports.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'
import { InputStream, OutputStream } from '../wasi-p2/io.js'
import { type Instantiate, instantiateComponent } from '../wasi-p2/run.js'
import { createOrivonClient } from './orivon-client.js'
import { OutputAcks, type ParentChannel } from './parent.js'
import { PipeReader } from './stdin-pipe.js'
import type { SpawnProgram, SpawnStart, StreamName } from './protocol.js'
import { runThreaded } from './runtime-spawn-wasix.js'

/** stdin as the program reads it: chunks from the page, until it ends the stream. */
class StdinQueue implements StdinSource {
  readonly #chunks: Uint8Array[] = []
  #ended = false
  #wake: (() => void) | undefined
  readonly #taken: (bytes: number) => void

  constructor (taken: (bytes: number) => void) { this.#taken = taken }

  push (data: Uint8Array): void { this.#chunks.push(data); this.#wake?.() }
  end (): void { this.#ended = true; this.#wake?.() }

  async read (max: number): Promise<Uint8Array> {
    while (this.#chunks.length === 0 && !this.#ended) await new Promise<void>((resolve) => { this.#wake = resolve })
    this.#wake = undefined
    const head = this.#chunks[0]
    if (head === undefined) return new Uint8Array(0)
    const part = head.subarray(0, max)
    if (part.length === head.length) this.#chunks.shift()
    else this.#chunks[0] = head.subarray(part.length)
    this.#taken(part.length)
    return part
  }
}

/** How a program that did not return or call proc_exit is reported, as Node reports a crashed child. */
function signalFor (error: unknown): string {
  return error instanceof WasiTerminated && error.reason === 'revoked' ? 'SIGKILL' : 'SIGABRT'
}

/** How the Worker loads a component's jco output; a test passes one that evaluates it against its JSPI namespace. */
export type LoadComponent = (glue: string) => Promise<Instantiate>

const importComponent: LoadComponent = async (glue) => ((await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ glue)) as { instantiate: Instantiate }).instantiate

export async function runSpawn (start: SpawnStart, parent: ParentChannel, wasm: typeof WebAssembly = WebAssembly, loadComponent: LoadComponent = importComponent): Promise<void> {
  // Said before the program runs, so the parent waits for what it has not read (../child-process/child-input.ts).
  const paces = (): void => { if (start.stdinPipe === undefined) parent.post({ type: 'stdin-ack', bytes: 0 }) }
  if (start.program.kind === 'threaded') {
    paces()
    return await runThreaded(start, start.program, parent, wasm)
  }
  if ((start.pipes?.length ?? 0) > 0 || start.ipc !== undefined) {
    parent.post({ type: 'failed', error: { name: 'Error', message: 'a WASI preview1 or 0.2 program has stdin, stdout and stderr only; build it with WASIX for more descriptors or an IPC channel', code: 'ENOSYS' } })
    return
  }
  const queued = new StdinQueue((bytes) => { parent.post({ type: 'stdin-ack', bytes }) })
  const stdin: StdinSource = start.stdinPipe === undefined ? queued : new PipeReader(start.stdinPipe)
  const acks = new OutputAcks()
  parent.onMessage((message) => {
    if (message.type === 'stdin') queued.push(message.data)
    else if (message.type === 'stdin-end') queued.end()
    else if (message.type === 'ack') acks.ack(message.stream)
  })
  // A copy crosses, never `data` itself: the host still reads `data.length` for nwritten.
  const sink = (stream: StreamName) => async (data: Uint8Array): Promise<void> => {
    const acked = acks.wait(stream)
    const copy = data.slice()
    parent.post({ type: 'output', stream, data: copy }, [copy.buffer])
    await acked
  }
  const orivon = createOrivonClient(start.orivon)
  // The link store (fs/links.ts) reaches the app's files as the rest of `fs` does; a program's Worker has no other orivon.
  if ((globalThis as { orivon?: unknown }).orivon === undefined) setOrivon(orivon as unknown as Orivon)
  const io = { stdin, stdout: sink('stdout'), stderr: sink('stderr') }
  // Node's tmpdir always exists and the site's files start empty: a program told it in $TMPDIR finds it too.
  if (start.env['TMPDIR'] === VIRTUAL_TMPDIR) await (orivon.fs as WasiFs | undefined)?.mkdir(VIRTUAL_TMPDIR.slice(VIRTUAL_ROOT.length + 1), { recursive: true }).catch(() => {})
  let run: () => Promise<number>
  try {
    run = start.program.kind === 'component'
      ? await prepareComponent(start, start.program, orivon, io, wasm, loadComponent)
      : await prepareProgram(start, start.program as Extract<SpawnProgram, { kind: 'core' }>, orivon, io, wasm)
  } catch (error) {
    parent.post({ type: 'failed', error: { name: 'Error', message: String((error as Error)?.message ?? error), code: 'ENOEXEC' } })
    return
  }
  paces()
  parent.post({ type: 'started' })
  try {
    parent.post({ type: 'exit', code: await run(), signal: null })
  } catch (error) {
    const signal = signalFor(error)
    // The program's stderr has what it wrote and nothing else, as on Linux.
    console.warn(`orivon WASI host: ${start.args[0] ?? 'the program'} ended by ${signal} after: ${String((error as Error)?.stack ?? error)}`)
    parent.post({ type: 'exit', code: null, signal })
  }
}

interface ChildIo {
  readonly stdin: StdinSource
  readonly stdout: (data: Uint8Array) => Promise<void>
  readonly stderr: (data: Uint8Array) => Promise<void>
}

async function prepareProgram (start: SpawnStart, program: Extract<SpawnProgram, { kind: 'core' }>, orivon: Record<string, unknown>, io: ChildIo, wasm: typeof WebAssembly): Promise<() => Promise<number>> {
  const host = createWasiHost({ fs: orivon.fs as WasiFs, args: start.args, env: start.env, preopens: start.preopens, ...io })
  let instance: WebAssembly.Instance
  try {
    instance = await wasm.instantiate(program.module, { wasi_snapshot_preview1: suspendingImports(host, wasm) } as WebAssembly.Imports)
  } catch (error) {
    throw new Error(`the program cannot be instantiated as a WASI command: ${String(error)}`)
  }
  return async () => await runCommand(instance, host, wasm)
}

async function prepareComponent (start: SpawnStart, program: Extract<SpawnProgram, { kind: 'component' }>, orivon: Record<string, unknown>, io: ChildIo, wasm: typeof WebAssembly, loadComponent: LoadComponent): Promise<() => Promise<number>> {
  let drain: (() => Promise<void>) | undefined
  const imports = componentImports({
    onDrain: (run) => { drain = run },
    fs: orivon.fs as WasiFs,
    sockets: socketNetOf(orivon.net as OrivonNet),
    preopens: start.preopens,
    args: start.args,
    env: start.env,
    stdin: new InputStream(async (max) => await io.stdin.read(max)),
    stdout: new OutputStream(io.stdout),
    stderr: new OutputStream(io.stderr)
  })
  const getCoreModule = async (name: string): Promise<WebAssembly.Module> => {
    const response = await fetch(new URL(name, program.base))
    if (!response.ok) throw new Error(`the component's core module ${name} is not served (${response.status})`)
    return await wasm.compile(await response.arrayBuffer())
  }
  try {
    const run = await instantiateComponent(await loadComponent(program.glue), getCoreModule, imports)
    // The page closes the program's sockets when it hears of the exit, so what they still hold goes first.
    return async () => {
      try {
        return await run()
      } finally {
        await drain?.()
      }
    }
  } catch (error) {
    throw new Error(`the component cannot be instantiated as a WASI 0.2 command: ${String((error as Error)?.message ?? error)}`)
  }
}
