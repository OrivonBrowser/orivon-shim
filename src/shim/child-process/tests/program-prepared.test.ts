// A WASIX program is compiled once, where it is loaded: a kernel handed that result compiles nothing.

import { afterEach, expect, it, vi } from 'vitest'
import { loadProgram } from '../program.js'
import { Compiler } from '../../wasix/kernel/programs/compile.js'

const ORIGIN = 'https://app.test'
/** Imports a shared memory, `env.memory`, of one page and at most two. */
const SHARED = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, 16, 1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 1, 2])

afterEach(() => { vi.unstubAllGlobals() })

it('hands a kernel a module it takes as its own, compiling nothing', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(SHARED)))
  const program = await loadProgram('/bin/prepared.wasm', [], ORIGIN)
  if (program.kind !== 'threaded' || program.prepared === undefined || program.bytes === undefined) throw new Error(`not prepared: ${program.kind}`)

  const compile = vi.fn(WebAssembly.compile)
  const compiler = new Compiler({ ...WebAssembly, compile }, true)
  const bytes = program.bytes.slice()
  compiler.adopt(bytes, program.prepared)
  expect((await compiler.compile(bytes)).module).toBe(program.prepared.module)
  // The same bytes read again, as an exec of the program reads them, are known by their content.
  expect((await compiler.compile(bytes.slice())).module).toBe(program.prepared.module)
  expect(compile).not.toHaveBeenCalled()
})
