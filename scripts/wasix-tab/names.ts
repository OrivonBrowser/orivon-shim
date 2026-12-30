// The page of scripts/wasix-names.mjs: random programs that look at names while they change others (src/shim/wasix/tests/fixtures/names-model.c), each on a
// kernel in a Worker of its own, over files the site ships in shared memory and one disk in this page's memory, whose calls cross a port as an app's do.
import { useLinkFs } from '../../src/shim/fs/link-store.js'
import { refresh } from '../../src/shim/fs/links.js'
import { InputQueue } from '../../src/shim/wasix/kernel/input.js'
import { createKernel } from '../../src/shim/wasix/kernel/kernel.js'
import { programOf } from '../../src/shim/wasix/kernel/programs/index.js'
import type { KernelOptions } from '../../src/shim/wasix/kernel/types.js'
import { createOrivonClient } from '../../src/shim/worker/orivon-client.js'
import { serveOrivon } from '../../src/shim/worker/orivon-server.js'
import { servedFilesFs } from '../../src/shim/worker/served-files-fs.js'
import { clear, memoryFs } from './memory-fs.js'

declare const GUEST: string

const FILES = ['m/a/index.js', 'm/a/package.json', 'm/a/lib/x.js', 'm/a/lib/y.js', 'm/b/b.js', 'm/b/Case.js']
const FOLDER = 'w'
const PLACE = 256
/** How long the kernel's Worker stays once its program has ended, as a site's own does (src/shim/worker/runtime-spawn-wasix.ts). */
const LINGER_MS = 100

interface Start { readonly port: MessagePort, readonly program: Uint8Array, readonly args: readonly string[], readonly archive: Uint8Array }
interface Ran { readonly output: string, readonly status: { readonly code?: number }, readonly asked: number }

/** In the Worker: one program to its end. */
async function run ({ port, program, args, archive }: Start): Promise<Ran> {
  const shipped = FILES.map((path, at) => ({ path: `${FOLDER}/${path}`, bytes: archive.subarray(at * PLACE, at * PLACE + `content of ${path}\n`.length) }))
  const fs = servedFilesFs((createOrivonClient(port) as unknown as { fs: never }).fs, shipped, FOLDER)
  useLinkFs(fs as never)
  await refresh()
  let output = ''
  let asked = 0
  const say = (data: Uint8Array): void => { output += new TextDecoder().decode(data.slice()) }
  const input = new InputQueue()
  input.end()
  const script = URL.createObjectURL(new Blob([GUEST], { type: 'text/javascript' }))
  const kernel = createKernel({ fs, input, createWorker: () => new Worker(script) as never, fetchFile: async () => undefined, output: say, errors: say, pid: 1, counted: (name: string) => { if (name === 'syscall 291') asked++ }, wasm: WebAssembly } as unknown as KernelOptions)
  kernel.run(await programOf(kernel, '/program.wasm', program), ['names-model', ...args], [`AT=/orivon/app/${FOLDER}`], '/')
  return { output, status: await kernel.ended as Ran['status'], asked }
}

/** In the page: the programs that `args` start beside each other, and what they wrote. */
async function together (all: ReadonlyArray<readonly string[]>): Promise<{ readonly log: string, readonly ran: readonly Ran[] }> {
  clear()
  await memoryFs.mkdir(FOLDER)
  const program = new Uint8Array(await (await fetch('/program')).arrayBuffer())
  const archive = new Uint8Array(new SharedArrayBuffer(1 << 16))
  FILES.forEach((path, at) => { archive.set(new TextEncoder().encode(`content of ${path}\n`), at * PLACE) })
  const ran = await Promise.all(all.map(async (args) => {
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1, { fs: memoryFs })
    const worker = new Worker('/page.js')
    try {
      return await new Promise<Ran>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<Ran>) => { resolve(data) }
        worker.onerror = (event) => { reject(new Error(event.message)) }
        worker.postMessage({ port: port2, program, args, archive } satisfies Start, [port2])
      })
    } finally {
      // The Worker closes itself: ended here at once, it would leave its program's Workers running for good, each with that program's memory.
      await server.dispose()
    }
  }))
  const text = async (name: string): Promise<string> => new TextDecoder('latin1').decode(await memoryFs.readFile(`${FOLDER}/${name}`).catch(() => new Uint8Array(0)))
  return { log: await text('log.0') + await text('log.1'), ran }
}

if (typeof document === 'undefined') {
  const scope = globalThis as unknown as { onmessage: (event: MessageEvent<Start>) => void, postMessage: (message: Ran) => void, close: () => void }
  scope.onmessage = ({ data }) => { void run(data).then((ran) => { scope.postMessage(ran) }, (error: unknown) => { setTimeout(() => { throw error }) }).finally(() => { setTimeout(() => { scope.close() }, LINGER_MS) }) }
} else Object.assign(globalThis, { together })
