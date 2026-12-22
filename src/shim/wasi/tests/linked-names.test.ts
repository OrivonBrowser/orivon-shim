// What a program under `node:wasi` does to a file that has several names, or to a symbolic link, beside Node's own WASI
// over the same files: a write through a name, a rename over one and of one, a removal. What fs answers is looked at in
// the realm that ran the program and in one that starts after it.

import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WASI as NodeWASI } from 'node:wasi'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, unloadShim } from '../../fs/tests/support/shim-on-disk.js'

afterEach(unloadShim)

type Real = typeof nodeFs
type Syscalls = Record<string, (...args: Array<number | bigint>) => number>
type Ctor = new (options: object) => { finalizeBindings: (instance: object, options: object) => void, wasiImport: Syscalls }

const PATH = 2000
const TO = 3000
const FD = 8

/** A program's calls with their arguments in its memory: folder 3 is the preopened one. */
class Program {
  readonly #memory = new WebAssembly.Memory({ initial: 1 })
  readonly #calls: Syscalls
  constructor (Wasi: Ctor, folder: string) {
    const wasi = new Wasi({ version: 'preview1', preopens: { '/': folder } })
    wasi.finalizeBindings({ exports: { memory: this.#memory } }, { memory: this.#memory })
    this.#calls = wasi.wasiImport
  }

  #text (text: string, at: number): [number, number] {
    const bytes = new TextEncoder().encode(text)
    new Uint8Array(this.#memory.buffer).set(bytes, at)
    return [at, bytes.length]
  }

  #call (name: string, ...args: Array<number | bigint>): void {
    expect([name, (this.#calls[name] as Syscalls[string])(...args)]).toEqual([name, 0])
  }

  /** Writes `text` at the start of the file at `path`, made when `create`. */
  write (path: string, text: string, create = false): void {
    const view = new DataView(this.#memory.buffer)
    this.#call('path_open', 3, 1, ...this.#text(path, PATH), create ? 1 : 0, 0x8200064n, 0n, 0, FD)
    const fd = view.getUint32(FD, true)
    const [at, length] = this.#text(text, PATH)
    view.setUint32(0, at, true)
    view.setUint32(4, length, true)
    this.#call('fd_write', fd, 0, 1, FD)
    this.#call('fd_close', fd)
  }

  rename (from: string, to: string): void { this.#call('path_rename', 3, ...this.#text(from, PATH), 3, ...this.#text(to, TO)) }
  unlink (path: string): void { this.#call('path_unlink_file', 3, ...this.#text(path, PATH)) }
}

const PROGRAMS: ReadonlyArray<[string, (program: Program) => void]> = [
  ['writes through a name', (program) => { program.write('a', 'WASI') }],
  ['writes through a symbolic link to a name', (program) => { program.write('l', 'WASI') }],
  ['renames a new file over a name', (program) => { program.rename('new', 'a') }],
  ['renames a name', (program) => { program.rename('a', 'c') }],
  ['removes a symbolic link and makes a file in its place', (program) => { program.unlink('l'); program.write('l', 'mine', true) }],
  ['removes a name', (program) => { program.unlink('a') }],
  ['renames a file with a mode and times set, and makes another at its old path', (program) => { program.rename('m', 'c'); program.write('m', 'm2', true) }],
  ['removes a file with a mode and times set, and makes another in its place', (program) => { program.unlink('m'); program.write('m', 'm2', true) }]
]

/** Every name in the folder: its text, its links, its mode, whether it is a symbolic link, and whether its times are the ones set. */
function look (fs: Real, folder: string): unknown {
  return ['a', 'b', 'c', 'l', 'm', 'new'].map((name) => {
    const path = `${folder}/${name}`
    if (!fs.existsSync(path)) return [name]
    const stat = fs.statSync(path)
    return [name, fs.readFileSync(path, 'utf8'), stat.nlink, (stat.mode & 0o777).toString(8), fs.lstatSync(path).isSymbolicLink(), stat.mtimeMs === 2_000_000]
  })
}

function seed (fs: Real, folder: string): void {
  fs.mkdirSync(folder)
  fs.writeFileSync(`${folder}/a`, 'data', { mode: 0o644 })
  fs.linkSync(`${folder}/a`, `${folder}/b`)
  fs.symlinkSync('b', `${folder}/l`)
  fs.writeFileSync(`${folder}/new`, 'NEW')
  fs.writeFileSync(`${folder}/m`, 'm')
  fs.chmodSync(`${folder}/m`, 0o600)
  fs.utimesSync(`${folder}/m`, 1000, 2000)
}

describe('a WASI program and a file with several names', () => {
  it.each(PROGRAMS)('one that %s leaves what it leaves under Node', async (_name, run) => {
    const scratch = mkdtempSync(join(tmpdir(), 'wasi-links-'))
    try {
      seed(nodeFs, `${scratch}/d`)
      run(new Program(NodeWASI as unknown as Ctor, `${scratch}/d`))
      const real = look(nodeFs, `${scratch}/d`)

      const { fs } = await loadShim('worker')
      seed(fs as unknown as Real, 'd')
      const { WASI } = await import('../node-wasi.js')
      run(new Program(WASI as unknown as Ctor, 'd'))
      expect(look(fs as unknown as Real, 'd')).toEqual(real)
      vi.resetModules()
      expect(look(await import('../../fs/fs.js') as unknown as Real, 'd')).toEqual(real)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
