// The `wasi` module target: Node's WASI class over window.orivon.fs. Where the thread has synchronous files each case
// runs on the running Node's own `node:wasi` and on the shim's, and the two outcomes must be equal; without them the
// program suspends on its file calls and start() is a promise.

import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WASI as NodeWASI } from 'node:wasi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { WasiJspiUnavailable } from '../instantiate.js'
import nodeWasi, { WASI, type WASIOptions } from '../node-wasi.js'
import { hasJspi, jspiWebAssembly } from './support/jspi.js'
import { TYPE, buildModule, op, wasiModule } from './support/wasm-module.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Ctor = new (options?: WASIOptions) => WASI

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
const NODE = NodeWASI as unknown as Ctor
let disk: RealDiskFs
let scratch: string
const realWebAssembly = globalThis.WebAssembly

beforeEach(async () => {
  disk = await createRealDiskFs()
  scratch = mkdtempSync(join(tmpdir(), 'node-wasi-'))
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
})

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  globalThis.WebAssembly = realWebAssembly
  vi.resetModules()
  await disk.cleanup()
  rmSync(scratch, { recursive: true, force: true })
})

function withSynchronousFiles (): void {
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon
}

/** What running `run` gave: its value, or the error's name, code and message. */
function outcome (run: () => unknown): unknown {
  try {
    return { value: run() }
  } catch (error) {
    const { name, code, message } = error as Error & { code?: string }
    return { name, code, message }
  }
}

const I = TYPE.I32
const ERRNO = [I]

/** Imports one call of each family and, as `_start`: writes argv and the environment's sizes, reads fd 0 once and writes it to fd 1, "e" to fd 2, then exits with `code`. */
function echoProgram (code: number, entry = '_start'): Uint8Array<ArrayBuffer> {
  return buildModule({
    exportName: entry,
    params: [],
    results: [],
    imports: [
      { module: 'wasi_snapshot_preview1', name: 'fd_read', params: [I, I, I, I], results: ERRNO },
      { module: 'wasi_snapshot_preview1', name: 'fd_write', params: [I, I, I, I], results: ERRNO },
      { module: 'wasi_snapshot_preview1', name: 'args_sizes_get', params: [I, I], results: ERRNO },
      { module: 'wasi_snapshot_preview1', name: 'environ_sizes_get', params: [I, I], results: ERRNO },
      { module: 'wasi_snapshot_preview1', name: 'proc_exit', params: [I], results: [] }
    ],
    data: [{ offset: 100, text: 'e' }],
    body: (call) => [
      op.i32(32), op.i32(36), call('args_sizes_get'), op.drop, op.i32(40), op.i32(44), call('environ_sizes_get'), op.drop,
      op.store(0, 200), op.store(4, 64), op.i32(0), op.i32(0), op.i32(1), op.i32(8), call('fd_read'), op.drop,
      op.store(12, 200), op.copy(16, 8), op.i32(1), op.i32(12), op.i32(1), op.i32(8), call('fd_write'), op.drop,
      op.store(20, 100), op.store(24, 1), op.i32(2), op.i32(20), op.i32(1), op.i32(8), call('fd_write'), op.drop,
      // argc and the environment's size go out too, as bytes, so both sides must count them alike.
      op.store(12, 32), op.store(16, 16), op.i32(1), op.i32(12), op.i32(1), op.i32(8), call('fd_write'), op.drop,
      op.i32(code), call('proc_exit')
    ]
  })
}

/** A reactor or command whose body does nothing. */
function emptyModule (entry: string): Uint8Array<ArrayBuffer> {
  return buildModule({ exportName: entry, params: [], results: [], imports: [], body: () => [] })
}

const instantiate = (wasi: WASI, bytes: Uint8Array<ArrayBuffer>, wasm: typeof WebAssembly = realWebAssembly): WebAssembly.Instance =>
  new wasm.Instance(new wasm.Module(bytes), wasi.getImportObject() as unknown as WebAssembly.Imports)

/** Runs a program on one side over files of its own, and answers what it returned and wrote, read at once. */
function runWithFiles (Side: Ctor, fs: { openSync: (path: string, flags: string) => number, closeSync: (fd: number) => void }, path: (name: string) => string, read: (name: string) => Uint8Array, options: Partial<WASIOptions>): unknown {
  const [stdin, stdout, stderr] = [fs.openSync(path('in'), 'r'), fs.openSync(path('out'), 'w'), fs.openSync(path('err'), 'w')]
  try {
    const wasi = new Side({ version: 'preview1', args: ['a', 'bb'], env: { X: '1', Y: undefined }, stdin, stdout, stderr, ...options })
    const returned = wasi.start(instantiate(wasi, echoProgram(7)))
    return { returned, out: [...read('out')], err: [...read('err')] }
  } finally {
    for (const fd of [stdin, stdout, stderr]) fs.closeSync(fd)
  }
}

describe('with synchronous files, beside node:wasi', () => {
  beforeEach(withSynchronousFiles)

  async function sides (): Promise<{ node: unknown, shim: unknown }> {
    writeFileSync(join(scratch, 'in'), 'hello stdin')
    writeFileSync(join(disk.root, 'in'), 'hello stdin')
    const fs = await import('../../fs/fs.js') as unknown as { openSync: (path: string, flags: string) => number, closeSync: (fd: number) => void }
    const shim = (await import('../node-wasi.js')).WASI as unknown as Ctor
    return {
      node: runWithFiles(NODE, { openSync, closeSync }, (n) => join(scratch, n), (n) => readFileSync(join(scratch, n)), {}),
      shim: runWithFiles(shim, fs, (n) => n, (n) => readFileSync(join(disk.root, n)), {})
    }
  }

  it('start() answers the exit number with stdin read and the output already written to the descriptors given', async () => {
    const { node, shim } = await sides()
    expect(shim).toEqual(node)
    expect(shim).toMatchObject({ returned: 7 })
  })

  it('getImportObject() gives plain functions, under the namespace of each version', () => {
    for (const version of ['preview1', 'unstable'] as const) {
      const names = (Side: Ctor): string[] => Object.keys(new Side({ version }).getImportObject())
      expect(names(WASI as unknown as Ctor)).toEqual(names(NODE))
    }
    const functions = Object.values(new WASI({ version: 'preview1' }).getImportObject()['wasi_snapshot_preview1'] as object)
    expect(functions.every((fn) => typeof fn === 'function' && !String(fn).startsWith('async'))).toBe(true)
  })

  it('takes options and instances, and refuses them, as Node does', () => {
    const memory = new WebAssembly.Memory({ initial: 1 })
    const cases: Array<(Side: Ctor) => unknown> = [
      (S) => new S(), (S) => new S(null as never), (S) => new S({} as WASIOptions), (S) => new S({ version: 'x' as 'preview1' }),
      (S) => new S({ version: 'preview1', args: 'x' as never }), (S) => new S({ version: 'preview1', env: 'x' as never }),
      (S) => new S({ version: 'preview1', env: null as never }), (S) => new S({ version: 'preview1', preopens: 'x' as never }),
      (S) => new S({ version: 'preview1', stdin: 'a' as never }), (S) => new S({ version: 'preview1', stdout: -1 }),
      (S) => new S({ version: 'preview1', stderr: 999 }), (S) => new S({ version: 'preview1', returnOnExit: 'a' as never }),
      (S) => new S({ version: 'preview1' }).start(undefined as never), (S) => new S({ version: 'preview1' }).start({} as never),
      (S) => new S({ version: 'preview1' }).start({ exports: {} } as never),
      (S) => new S({ version: 'preview1' }).start({ exports: { memory } } as never),
      (S) => new S({ version: 'preview1' }).start({ exports: { memory, _start () {}, _initialize () {} } } as never),
      (S) => new S({ version: 'preview1' }).start({ exports: { memory, _start () {} } } as never),
      (S) => new S({ version: 'preview1' }).initialize({ exports: { memory, _start () {} } } as never),
      (S) => new S({ version: 'preview1' }).initialize({ exports: { memory, _initialize: 1 } } as never),
      (S) => new S({ version: 'preview1' }).initialize({ exports: { memory } } as never),
      (S) => { const wasi = new S({ version: 'preview1' }); wasi.initialize({ exports: { memory } } as never); wasi.initialize({ exports: { memory } } as never) },
      (S) => (new S({ version: 'preview1' }).wasiImport['args_sizes_get'] as (a: number, b: number) => number)(0, 4),
      (S) => (new S({ version: 'preview1' }).wasiImport['fd_write'] as (...a: number[]) => number)(1, 0, 0, 0)
    ]
    for (const run of cases) expect(outcome(() => run(WASI as unknown as Ctor))).toEqual(outcome(() => run(NODE)))
  })

  it('throws Node\'s uvwasi_init errors for a preopen that is missing or a file', async () => {
    await disk.syncFs.open('plain', 'w').close()
    writeFileSync(join(scratch, 'plain'), '')
    const run = (Side: Ctor, guest: string): unknown => outcome(() => new Side({ version: 'preview1', preopens: { '/a': guest } }))
    for (const name of ['nothing', 'plain']) {
      expect(run(WASI as unknown as Ctor, name)).toEqual(run(NODE, join(scratch, name)))
    }
  })

  it('has run _initialize when initialize() returns', () => {
    const run = buildModule({
      exportName: '_initialize',
      params: [],
      results: [],
      imports: [{ module: 'wasi_snapshot_preview1', name: 'fd_write', params: [I, I, I, I], results: ERRNO }],
      data: [{ offset: 100, text: 'up' }],
      body: (call) => [op.store(0, 100), op.store(4, 2), op.i32(1), op.i32(0), op.i32(1), op.i32(8), call('fd_write'), op.drop]
    })
    const written: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { written.push(String.fromCharCode(...chunk as Uint8Array)); return true })
    try {
      const wasi = new WASI({ version: 'preview1' })
      expect(wasi.initialize(instantiate(wasi, run))).toBeUndefined()
      expect(written).toEqual(['up'])
    } finally {
      spy.mockRestore()
    }
  })

  it('returnOnExit: false exits the process with the code', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exited') }) as never)
    try {
      const wasi = new WASI({ version: 'preview1', returnOnExit: false })
      expect(() => wasi.start(instantiate(wasi, wasiModule({ imports: ['proc_exit'], body: (call) => [op.i32(3), call('proc_exit')] })))).toThrow('exited')
      expect(exit).toHaveBeenCalledWith(3)
    } finally {
      exit.mockRestore()
    }
  })

  it('names the class WASI and refuses an unbuilt member of the module by name', () => {
  it('a name Node\'s wasi lacks is undefined', () => {
    expect((nodeWasi as unknown as { somethingElse?: unknown }).somethingElse).toBeUndefined()
    expect(outcome(() => new WASI({ version: 'preview1' }).start(instantiate(new WASI({ version: 'preview1' }), emptyModule('_start'))))).toEqual({ value: 0 })
  })
})

/** Opens `name` under fd 3 and exits with path_open's errno. */
function openAndExit (name: string): Uint8Array<ArrayBuffer> {
  return wasiModule({
    imports: ['path_open', 'proc_exit'],
    data: [{ offset: 200, text: name }],
    body: (call) => [
      op.i32(3), op.i32(0), op.i32(200), op.i32(name.length), op.i32(1), op.i64((1n << 1n) | (1n << 6n)), op.i64(0n), op.i32(0), op.i32(16),
      call('path_open'), call('proc_exit')
    ]
  })
}

describe('without synchronous files', () => {
  it('names the missing engine feature rather than building imports that would trap', () => {
    globalThis.WebAssembly = { ...realWebAssembly } as typeof WebAssembly
    expect(() => new WASI({ version: 'preview1' })).toThrow(WasiJspiUnavailable)
  })

  describe.skipIf(!hasJspi)('with JSPI', () => {
    beforeEach(() => { globalThis.WebAssembly = jspiWebAssembly })

    it('runs a command against the preopens it was given, and resolves with the exit code', async () => {
      const wasi = new WASI({ version: 'preview1', preopens: { '/': '/orivon/app' } })
      expect(wasi.getImportObject()['wasi_snapshot_preview1']).toBe(wasi.wasiImport)
      expect(await wasi.start(instantiate(wasi, openAndExit('made.txt'), jspiWebAssembly))).toBe(0)
      expect(await disk.existsOnDisk('made.txt')).toBe(true)
    })

    it('has no preopens unless given some, as in Node, so fd 3 is BADF, and starts once', async () => {
      const wasi = new WASI({ version: 'preview1' })
      const command = instantiate(wasi, openAndExit('x'), jspiWebAssembly)
      expect(await wasi.start(command)).toBe(8)
      expect(() => wasi.start(command)).toThrow(expect.objectContaining({ code: 'ERR_WASI_ALREADY_STARTED' }))
    })
  })
})
