// The page of scripts/wasix-tab.mjs: the kernel on the page's own thread, or with `worker` in a Worker of its own as a
// spawn from a page has it, each program in a Web Worker, over files in memory.
import { useLinkFs } from '../../src/shim/fs/link-store.js'
import { refresh } from '../../src/shim/fs/links.js'
import { asksForCasts } from '../../src/shim/wasix/call-casts.js'
import { InputQueue } from '../../src/shim/wasix/kernel/input.js'
import { createKernel } from '../../src/shim/wasix/kernel/kernel.js'
import { programOf } from '../../src/shim/wasix/kernel/programs/index.js'
import type { KernelOptions } from '../../src/shim/wasix/kernel/types.js'
import { memoryFs, put } from './memory-fs.js'

declare const GUEST: string
declare const SERVER: string

/** A Unix socket path served to the program, by the kind of server (server.ts). */
interface Served { readonly path: string, readonly kind: 'echo' | 'script' }

interface Run { readonly program: string, readonly args: readonly string[], readonly env: readonly string[], readonly files: readonly string[], readonly serve?: Served, readonly worker?: boolean }

/** Starts the server and answers the kernel's end of its port, with what it last said it saw. */
function serve ({ path, kind }: Served): { socket: { path: string, port: MessagePort }, seen: () => unknown } {
  const worker = new Worker(URL.createObjectURL(new Blob([SERVER], { type: 'text/javascript' })))
  const { port1, port2 } = new MessageChannel()
  let seen: unknown = []
  worker.onmessage = ({ data }) => { seen = data }
  worker.postMessage({ kind, port: port2 }, [port2])
  return { socket: { path, port: port1 }, seen: () => seen }
}

async function run (what: Run): Promise<{ output: string, status: unknown, seen?: unknown }> {
  for (const file of what.files) put(file, new Uint8Array(await (await fetch(`/files/${file}`)).arrayBuffer()))
  const script = URL.createObjectURL(new Blob([GUEST], { type: 'text/javascript' }))
  let output = ''
  const decoder = new TextDecoder()
  const say = (data: Uint8Array): void => { output += decoder.decode(data.slice(), { stream: true }) }
  const fs = memoryFs as unknown as KernelOptions['fs']
  useLinkFs(fs as never)
  await refresh()
  // A program that reads its standard input finds it at its end.
  const input = new InputQueue()
  input.end()
  const server = what.serve === undefined ? undefined : serve(what.serve)
  const kernel = createKernel({
    ...(server === undefined ? {} : { sockets: [server.socket] }),
    fs,
    input,
    createWorker: () => new Worker(script) as never,
    fetchFile: async () => undefined,
    // The shell and tools the package carries, as a site built with the plugin serves them.
    packagedFile: async (file: string) => {
      const found = await fetch(`/programs/${file}.gz`)
      return found.ok ? new Uint8Array(await found.arrayBuffer()) : undefined
    },
    output: say,
    errors: say,
    pid: 1,
    // As a spawn asks for it.
    casts: asksForCasts(what.env),
    wasm: WebAssembly
  } as unknown as KernelOptions)
  const bytes = await memoryFs.readFile(what.program)
  const program = await programOf(kernel, `/${what.program}`, bytes)
  kernel.run(program, [what.program, ...what.args], what.env, '/')
  const status = await kernel.ended
  if (server === undefined) return { output, status }
  // What the server found reaches this thread a moment after the program ends.
  await new Promise((resolve) => { setTimeout(resolve, 300) })
  return { output, status, seen: server.seen() }
}

type Ran = Awaited<ReturnType<typeof run>>

/** This script again, as the Worker the kernel is in. */
async function inWorker (what: Run): Promise<Ran> {
  const worker = new Worker('/page.js')
  return await new Promise<Ran>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Ran>) => { resolve(data) }
    worker.onerror = (event) => { reject(new Error(event.message)) }
    worker.postMessage({ ...what, worker: false })
  })
}

if (typeof document === 'undefined') {
  const scope = globalThis as unknown as { onmessage: (event: MessageEvent<Run>) => void, postMessage: (message: Ran) => void }
  scope.onmessage = ({ data }) => { void run(data).then((ran) => { scope.postMessage(ran) }) }
} else Object.assign(globalThis, { run: async (what: Run) => await (what.worker === true ? inWorker(what) : run(what)) })
