// The page of scripts/wasix-tab.mjs: the kernel on the page's own thread, each program in a Web Worker, over files in memory.
import { useLinkFs } from '../../src/shim/fs/link-store.js'
import { refresh } from '../../src/shim/fs/links.js'
import { asksForCasts } from '../../src/shim/wasix/call-casts.js'
import { InputQueue } from '../../src/shim/wasix/kernel/input.js'
import { createKernel } from '../../src/shim/wasix/kernel/kernel.js'
import { programOf } from '../../src/shim/wasix/kernel/programs/index.js'
import type { KernelOptions } from '../../src/shim/wasix/kernel/types.js'
import { memoryFs, put } from './memory-fs.js'

declare const GUEST: string

interface Run { readonly program: string, readonly args: readonly string[], readonly env: readonly string[], readonly files: readonly string[] }

async function run (what: Run): Promise<{ output: string, status: unknown }> {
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
  const kernel = createKernel({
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
  return { output, status }
}

Object.assign(globalThis, { run })
