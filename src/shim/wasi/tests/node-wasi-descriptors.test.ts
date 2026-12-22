// Reference: Node on Linux.
// `new WASI` beside the running Node's `node:wasi`: the standard descriptors the program is given, and where its paths may
// go. The imports are called directly, over a memory of the test's own.

import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WASI as NodeWASI } from 'node:wasi'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim, type Fs } from '../../fs/tests/support/shim-on-disk.js'

const dirs: string[] = []

afterEach(async () => {
  await unloadShim()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Calls = Record<string, (...args: Array<number | bigint>) => number>
interface Program {
  readonly f: Calls
  open (path: string): number | string
  path (call: string, from: string, to: string): number
  fdstat (fd: number): unknown
  write (fd: number, text: string): number
}
type Case = (fs: Fs, at: (name: string) => string, program: (options: Record<string, unknown>) => Program) => unknown

function programOf (Wasi: typeof NodeWASI, options: Record<string, unknown>): Program {
  const memory = new WebAssembly.Memory({ initial: 1 })
  const wasi = new Wasi({ version: 'preview1', ...options })
  wasi.finalizeBindings({ exports: { memory } } as never, { memory } as never)
  const f = wasi.wasiImport as Calls
  const view = (): DataView => new DataView(memory.buffer)
  const put = (text: string, at: number): number => {
    const bytes = new TextEncoder().encode(text)
    new Uint8Array(memory.buffer).set(bytes, at)
    return bytes.length
  }
  return {
    f,
    open: (path) => {
      const errno = f['path_open']!(3, 1, 200, put(path, 200), 0, 0x2n, 0n, 0, 8)
      return errno === 0 ? 'opened' : errno
    },
    path: (call, from, to) => f[call]!(3, 200, put(from, 200), 3, 400, put(to, 400)),
    fdstat: (fd) => {
      const errno = f['fd_fdstat_get']!(fd, 100)
      return errno === 0 ? [view().getUint8(100), view().getUint16(102, true)] : errno
    },
    write: (fd, text) => {
      view().setUint32(0, 600, true)
      view().setUint32(4, put(text, 600), true)
      return f['fd_write']!(fd, 0, 1, 8)
    }
  }
}

async function same (run: Case): Promise<void> {
  const { fs } = await loadShim('worker')
  const { WASI } = await import('../node-wasi.js')
  const dir = mkdtempSync(join(tmpdir(), 'orivon-wasi-'))
  dirs.push(dir)
  const ours = await run(fs, (name) => name, (options) => programOf(WASI as unknown as typeof NodeWASI, options))
  const theirs = await run(nodeFs as unknown as Fs, (name) => join(dir, name), (options) => programOf(NodeWASI, options))
  expect(ours).toEqual(theirs)
}

const code = (run: () => unknown): unknown => { try { run(); return null } catch (error) { return (error as { code: string }).code } }

describe('new WASI beside node:wasi', () => {
  it.each(['r', 'w', 'a', 'w+', 'a+'])('reports the flags of a file opened %s as standard output', async (flag) => {
    await same((fs, at, program) => {
      fs.writeFileSync(at('f'), '')
      const fd = fs.openSync(at('f'), flag)
      return program({ stdout: fd }).fdstat(1)
    })
  })

  it('reports a folder given as stdin as a folder', async () => {
    await same((fs, at, program) => {
      fs.mkdirSync(at('d'))
      const guest = program({ stdin: fs.openSync(at('d'), 'r') })
      return [guest.fdstat(0), guest.f['fd_read']!(0, 0, 0, 8)]
    })
  })

  it('closes the file behind a standard descriptor the program closes', async () => {
    await same((fs, at, program) => {
      const fd = fs.openSync(at('f'), 'w')
      const guest = program({ stdout: fd })
      return [guest.f['fd_close']!(1), guest.write(1, 'x'), code(() => fs.writeSync(fd, 'z'))]
    })
  })

  it('stays at `/` above a preopen named `/`, and opens a preopen through a symbolic link', async () => {
    await same((fs, at, program) => {
      fs.mkdirSync(at('d/sub'), { recursive: true })
      fs.writeFileSync(at('secret'), 's')
      fs.writeFileSync(at('d/f'), 'f')
      fs.symlinkSync('d', at('l'))
      const guest = program({ preopens: { '/': at('l') } })
      return [guest.open('../secret'), guest.open('sub/../../secret'), guest.open('../f'), guest.open('/secret'), guest.path('path_rename', 'f', '../out'), fs.existsSync(at('d/out'))]
    })
  })
})
