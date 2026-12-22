// The `wasi` module target: Node's WASI class over window.orivon.fs. Where the thread has synchronous files each case
// runs on the running Node's own `node:wasi` and on the shim's, and the two outcomes must be equal; without them the
// program suspends on its file calls and start() is a promise.

import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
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
interface FsSide {
  openSync: (path: string, flags: string) => number
  closeSync: (fd: number) => void
  readSync: (fd: number, buffer: Uint8Array, offset: number, length: number, position: null) => number
}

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

  it('a file given as stdin, stdout or stderr is that file: its size, its type, a seek and a positioned read', async () => {
    writeFileSync(join(scratch, 'in'), '0123456789')
    writeFileSync(join(disk.root, 'in'), '0123456789')
    const fs = await import('../../fs/fs.js') as unknown as FsSide
    const shim = (await import('../node-wasi.js')).WASI as unknown as Ctor
    const probe = (Side: Ctor, side: FsSide, path: (name: string) => string): unknown => {
      const stdin = side.openSync(path('in'), 'r')
      const stdout = side.openSync(path('out'), 'w+')
      try {
        const wasi = new Side({ version: 'preview1', stdin, stdout })
        const memory = new WebAssembly.Memory({ initial: 1 })
        wasi.start({ exports: { memory, _start () {} } } as unknown as WebAssembly.Instance)
        const call = (name: string, ...args: unknown[]): number => (wasi.wasiImport[name] as (...a: unknown[]) => number)(...args)
        const view = new DataView(memory.buffer)
        const text = (at: number, length: number): string => String.fromCharCode(...new Uint8Array(memory.buffer, at, length))
        view.setUint32(0, 200, true); view.setUint32(4, 4, true)
        const seen: unknown[] = []
        seen.push(call('fd_filestat_get', 0, 100), view.getUint8(116), view.getBigUint64(132, true))
        seen.push(call('fd_seek', 0, 2n, 0, 64), view.getBigUint64(64, true))
        seen.push(call('fd_read', 0, 0, 1, 72), view.getUint32(72, true), text(200, 4))
        seen.push(call('fd_tell', 0, 64), view.getBigUint64(64, true))
        seen.push(call('fd_pread', 0, 0, 1, 1n, 72), text(200, 4))
        seen.push(call('fd_seek', 0, -1n, 2, 64), view.getBigUint64(64, true), call('fd_seek', 0, -20n, 0, 64))
        seen.push(call('fd_write', 1, 0, 1, 72), call('fd_seek', 1, 0n, 0, 64), call('fd_read', 1, 0, 1, 72), text(200, 4))
        // The cursor is the descriptor's own: the caller's next read goes on where the program stopped.
        const rest = new Uint8Array(8)
        seen.push(side.readSync(stdin, rest, 0, 8, null), [...rest])
        return seen
      } finally {
        side.closeSync(stdin)
        side.closeSync(stdout)
      }
    }
    expect(probe(shim, fs, (n) => n)).toEqual(probe(NODE, { openSync, closeSync, readSync }, (n) => join(scratch, n)))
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
    expect(WASI.name).toBe('WASI')
    expect(() => (nodeWasi as unknown as { somethingElse: () => void }).somethingElse()).toThrow()
    expect(outcome(() => new WASI({ version: 'preview1' }).start(instantiate(new WASI({ version: 'preview1' }), emptyModule('_start'))))).toEqual({ value: 0 })
  })
})

/** The imports of one side over the folder `preopen` as fd 3, called directly against a memory of its own. */
function direct (Side: Ctor, preopen: string): { call: (name: string, ...args: unknown[]) => number, view: DataView, put: (at: number, text: string) => number, text: (at: number, length: number) => string } {
  const wasi = new Side({ version: 'preview1', preopens: { '/d': preopen } })
  const memory = new WebAssembly.Memory({ initial: 1 })
  wasi.start({ exports: { memory, _start () {} } } as unknown as WebAssembly.Instance)
  const bytes = new Uint8Array(memory.buffer)
  return {
    call: (name, ...args) => (wasi.wasiImport[name] as (...a: unknown[]) => number)(...args),
    view: new DataView(memory.buffer),
    put: (at, text) => { bytes.set(new TextEncoder().encode(text), at); return text.length },
    text: (at, length) => String.fromCharCode(...bytes.subarray(at, at + length))
  }
}

// Node's test/wasi fixtures readdir, create_symlink, link, stat and poll, as calls on the imports. They need the preview1
// host's `listsItself` option, symbolic links, file times and the hang-up flag of poll_oneoff. link.c needs a hard link, which no site's files have.
describe('with synchronous files, what the preview1 host answers', () => {
  beforeEach(withSynchronousFiles)

  async function beside (run: (side: ReturnType<typeof direct>) => unknown): Promise<void> {
    // A folder below the root, since the root of a site's files cannot be listed.
    for (const root of [scratch, disk.root]) {
      mkdirSync(join(root, 'd'))
      writeFileSync(join(root, 'd', 'input.txt'), 'hello')
    }
    const shim = (await import('../node-wasi.js')).WASI as unknown as Ctor
    expect(run(direct(shim, '/orivon/app/d'))).toEqual(run(direct(NODE, join(scratch, 'd'))))
  }

  /** Opens `name` under fd 3 to read and write, and answers the errno and what it holds. */
  function contents ({ call, view, put, text }: ReturnType<typeof direct>, name: string): unknown[] {
    const errno = call('path_open', 3, 1, 300, put(300, name), 0, (1n << 1n) | (1n << 6n), 0n, 0, 400)
    view.setUint32(0, 500, true); view.setUint32(4, 16, true)
    const read = errno === 0 ? call('fd_read', view.getUint32(400, true), 0, 1, 404) : errno
    return [errno, read, errno === 0 ? text(500, view.getUint32(404, true)) : '']
  }

  // Waits for the host of the WASIX run: `listsItself`.
  it.skip('lists a folder without . and ..', async () => {
    await beside(({ call, view, text }) => {
      const errno = call('fd_readdir', 3, 1000, 4000, 0n, 8)
      const names: string[] = []
      for (let at = 1000; at < 1000 + view.getUint32(8, true);) {
        const length = view.getUint32(at + 16, true)
        names.push(text(at + 24, length))
        at += 24 + length
      }
      return [errno, names.sort()]
    })
  })

  // Waits for the host of the WASIX run: path_symlink.
  it.skip('makes a symbolic link and reads through it', async () => {
    await beside((side) => [side.call('path_symlink', 100, side.put(100, 'input.txt'), 3, 200, side.put(200, 'soft')), contents(side, 'soft')])
  })

  // Waits for the host of the WASIX run: path_link, which refuses with EPERM, as a volume with no hard links does.
  it.skip('refuses a hard link with EPERM', async () => {
    const shim = (await import('../node-wasi.js')).WASI as unknown as Ctor
    writeFileSync(join(disk.root, 'input.txt'), 'hello')
    const { call, put } = direct(shim, '/orivon/app')
    expect(call('path_link', 3, 0, 100, put(100, 'input.txt'), 3, 200, put(200, 'hard'))).toBe(63)
  })

  // Waits for the host of the WASIX run: fd_filestat_set_times.
  it.skip('sets the times of a file', async () => {
    await beside(({ call, view, put }) => {
      call('path_open', 3, 0, 300, put(300, 'input.txt'), 0, (1n << 1n) | (1n << 21n) | (1n << 23n), 0n, 0, 400)
      const fd = view.getUint32(400, true)
      const errno = call('fd_filestat_set_times', fd, 4_000_000_000n, 9_000_000_000n, 1 | 4)
      call('fd_filestat_get', fd, 600)
      return [errno, view.getBigUint64(640, true), view.getBigUint64(648, true)]
    })
  })

  // Waits for the host of the WASIX run: the hang-up flag. Node gives it for a pipe at its end, as poll.c asserts.
  it.skip('says stdin hung up when it is a pipe at its end', () => {
    const real = process.stdin
    const ended = new Readable({ read () {} })
    ended.push(null)
    ended.read()
    Object.defineProperty(process, 'stdin', { value: ended, configurable: true })
    try {
      const { call, view } = direct(WASI as unknown as Ctor, '/orivon/app')
      view.setUint8(8, 1)
      view.setUint32(16, 0, true)
      expect([call('poll_oneoff', 0, 100, 1, 96), view.getUint16(108, true), view.getUint16(124, true)]).toEqual([0, 0, 1])
    } finally {
      Object.defineProperty(process, 'stdin', { value: real, configurable: true })
    }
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
