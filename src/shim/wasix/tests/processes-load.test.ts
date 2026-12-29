// Finding a program, and what the proc_* calls read from a program's memory: without an engine run, over a real folder.

import { useLinkFs } from '../../fs/link-store.js'
import { refresh } from '../../fs/links.js'
import { makeExecutable } from './support/executable.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { PathError } from '../../wasi/fds.js'
import { GuestMemory } from '../../wasi/memory.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Descriptors } from '../kernel/descriptors.js'
import { processesCalls } from '../kernel/calls/processes.js'
import { E } from '../kernel/errno.js'
import { openPath } from '../kernel/vfs/open.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { Budget, environment, execLines, MAX_ARGUMENT_BYTES, merged, stringArray, text } from '../kernel/programs/arguments.js'
import { findProgram } from '../kernel/programs/index.js'
import { applyActions, fileActions, ignoredSignals } from '../kernel/programs/spawn.js'
import { type Call, type Kernel, NEVER, type OpenFile, type Process } from '../kernel/types.js'

/** An empty module: the smallest thing an engine compiles. */
const WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
const folders: string[] = []
afterAll(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })

async function family (own: Record<string, string | Uint8Array>, served: Record<string, string | Uint8Array> = {}): Promise<{ kernel: Kernel, fetchFile: ReturnType<typeof vi.fn> }> {
  const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-load-'))
  folders.push(folder)
  for (const [name, content] of Object.entries(own)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), content)
    makeExecutable(folder, name)
  }
  const disk = await createRealDiskFs(folder)
  useLinkFs(disk.orivon.fs)
  await refresh()
  const fetchFile = vi.fn(async (path: string) => {
    const content = served[path]
    return content === undefined ? undefined : typeof content === 'string' ? new TextEncoder().encode(content) : content
  })
  return { kernel: { options: { fs: disk.orivon.fs, fetchFile, wasm: WebAssembly } } as unknown as Kernel, fetchFile }
}

const found = async (kernel: Kernel, name: string, searchPath?: string, args: string[] = [name]): Promise<{ path: string, args: readonly string[] }> => {
  const result = await findProgram(kernel, name, { cwd: '/', searchPath, args })
  return { path: result.program.path, args: result.args }
}
const errno = async (work: Promise<unknown>): Promise<number | undefined> => await work.then(() => 0, (error) => (error as PathError).errno)

describe('finding a program', () => {
  it('takes the site\'s own file before what the site serves, under both roots', async () => {
    const { kernel } = await family({ 'bin/tool': WASM }, { '/bin/tool': WASM, '/bin/other.wasm': WASM })
    expect((await found(kernel, '/bin/tool')).path).toBe('/bin/tool')
    expect((await found(kernel, '/orivon/app/bin/tool')).path).toBe('/orivon/app/bin/tool')
    expect((await found(kernel, '/bin/other')).path).toBe('/bin/other.wasm')
  })

  it('searches the folders of PATH in order, then the root of the site, as child_process.spawn does', async () => {
    const { kernel } = await family({ 'two/tool': WASM }, { '/one/tool.wasm': WASM, '/rooted.wasm': WASM })
    expect((await found(kernel, 'tool', '/none:/two:/one')).path).toBe('/two/tool')
    expect((await found(kernel, 'tool', '/one:/two')).path).toBe('/one/tool.wasm')
    expect((await found(kernel, 'rooted', '/bin')).path).toBe('/rooted.wasm')
    expect(await errno(found(kernel, 'tool'))).toBe(E.NOENT)
  })

  it('does not take a front page served for a missing file, and refuses a native program by NOEXEC', async () => {
    const { kernel } = await family({}, { '/bin/page': '<!doctype html>', '/bin/elf': new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2]) })
    expect(await errno(found(kernel, '/bin/page'))).toBe(E.NOENT)
    expect(await errno(found(kernel, '/bin/elf'))).toBe(E.NOEXEC)
  })

  it('answers what execve answers for a folder, a text file, a cut module, a file in the way and a long name', async () => {
    const { kernel } = await family({ 'dir/kept': '', 'text': 'no', 'cut': WASM.subarray(0, 6), 'broken': new Uint8Array([...WASM, 1, 9, 9]) })
    expect(await errno(found(kernel, '/dir'))).toBe(E.ACCES)
    expect(await errno(found(kernel, '/text'))).toBe(E.NOEXEC)
    expect(await errno(found(kernel, '/cut'))).toBe(E.NOEXEC)
    expect(await errno(found(kernel, '/broken'))).toBe(E.NOEXEC)
    expect(await errno(found(kernel, '/text/child'))).toBe(E.NOTDIR)
    expect(await errno(found(kernel, `/${'a'.repeat(256)}`))).toBe(E.NAMETOOLONG)
    expect(await errno(found(kernel, ''))).toBe(E.NOENT)
  })

  it('hands a script to its interpreter, with the one argument of its line and the path it was run by', async () => {
    const { kernel } = await family({ interpreter: WASM, script: '#!/interpreter -a  -b \nbody', 'bin/found': '#!/interpreter\n' })
    expect(await found(kernel, './script', undefined, ['given', 'x'])).toEqual({ path: '/interpreter', args: ['/interpreter', '-a  -b', './script', 'x'] })
    expect((await found(kernel, 'found', '/bin', ['found'])).args).toEqual(['/interpreter', '/bin/found'])
  })

  it('follows five scripts, and answers ELOOP at the sixth', async () => {
    const chain = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`s${index}`, `#!/${index === 5 ? 'end' : `s${index + 1}`}\n`]))
    const { kernel } = await family({ ...chain, end: WASM })
    expect((await found(kernel, '/s1')).path).toBe('/end')
    expect(await errno(found(kernel, '/s0'))).toBe(E.LOOP)
  })

  it('compiles the same bytes once', async () => {
    const { kernel } = await family({ one: WASM, two: WASM })
    const first = await findProgram(kernel, '/one', { cwd: '/', args: ['one'] })
    const second = await findProgram(kernel, '/two', { cwd: '/', args: ['two'] })
    expect(second.program.module).toBe(first.program.module)
  })

  it('shows a served program as a file in a folder programs are looked for in, asking the site once', async () => {
    const { kernel, fetchFile } = await family({ 'etc/kept': '' }, { '/bin/sh.wasm': WASM, '/usr/sh': WASM })
    const call = { kernel, process: { cwd: '/', env: ['PATH=/opt'], fds: new Descriptors(), program: { bytes: WASM } } } as unknown as Call
    const vfs = vfsFor(kernel)
    const stat = async (path: string) => await vfs.stat('/', path, true, call).then((found) => Number(found.size), (error) => (error as PathError).errno)
    expect(await stat('/bin/sh')).toBe(WASM.length)
    expect(await stat('/bin/sh')).toBe(WASM.length)
    expect(fetchFile.mock.calls.map(([path]) => path)).toEqual(['/bin/sh', '/bin/sh.wasm'])
    expect(await stat('/usr/sh')).toBe(E.NOENT)
    expect(await stat('/bin/none')).toBe(E.NOENT)
    expect((await vfs.list('/bin', call)).map((entry) => entry.name)).toEqual(['.', '..', 'sh'])

    const open = async (path: string, rights: bigint, oflags = 0) => await openPath(vfs, call, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
    expect(await (await open('/bin/sh', 2n)).read(call, 100)).toEqual(WASM)
    // The site's files are root's to a program: read, and never written through it.
    expect(await errno(open('/bin/sh', 64n))).toBe(E.ACCES)
    expect(await errno(open('/bin/sh', 2n, 1 | 4))).toBe(E.EXIST)
  })

  it('takes a file the site\'s own files hold before what it serves', async () => {
    const { kernel } = await family({ 'bin/sh': new Uint8Array([...WASM, 0, 1, 0]) }, { '/bin/sh': WASM })
    const call = { process: { cwd: '/', env: [], fds: new Descriptors() } } as unknown as Call
    expect((await vfsFor(kernel).stat('/', '/bin/sh', true, call)).size).toBe(BigInt(WASM.length + 3))
  })
})

describe('what a call reads from a program', () => {
  const memoryWith = (): GuestMemory => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 40 }))
    return memory
  }
  const writeArray = (memory: GuestMemory, at: number, strings: readonly string[]): void => {
    let next = at + strings.length * 4
    strings.forEach((value, index) => {
      memory.u32(at + index * 4, next)
      memory.bytes(next, value.length + 1).set(new TextEncoder().encode(`${value}\0`))
      next += value.length + 1
    })
  }

  it('reads an array of strings, within ARG_MAX and the memory', () => {
    const memory = memoryWith()
    writeArray(memory, 16, ['a b', '', 'c\nd'])
    expect(stringArray(memory, 16, 3, new Budget())).toEqual(['a b', '', 'c\nd'])
    expect(() => stringArray(memory, 16, 1 << 20, new Budget())).toThrow(expect.objectContaining({ errno: E['2BIG'] }))
    expect(() => text(memory, 0, MAX_ARGUMENT_BYTES + 1)).toThrow(expect.objectContaining({ errno: E['2BIG'] }))
    memory.u32(16, 40 * 65536 + 4)
    expect(() => stringArray(memory, 16, 1, new Budget())).toThrow(expect.objectContaining({ errno: E.FAULT }))
  })

  it('refuses strings that add up to more than the room there is', () => {
    const memory = memoryWith()
    const big = 'x'.repeat(1 << 20)
    memory.u32(16, 100)
    memory.u32(20, 100)
    memory.u32(24, 100)
    memory.bytes(100, big.length).fill(120)
    memory.u8(100 + big.length, 0)
    expect(() => stringArray(memory, 16, 3, new Budget())).toThrow(expect.objectContaining({ errno: E['2BIG'] }))
  })

  it('splits the older forms, and merges their environment into the caller\'s', () => {
    expect(execLines('a\nb\r\n\n')).toEqual(['a', 'b'])
    expect(execLines('')).toEqual([])
    expect(merged(['A=1', 'B=2'], ['A=3', 'C=4'])).toEqual(['A=3', 'B=2', 'C=4'])
    expect(() => environment(['NOEQUALS'])).toThrow(expect.objectContaining({ errno: E.INVAL }))
  })

  it('applies the dispositions posix_spawn asked for over what the caller ignores', () => {
    const memory = memoryWith()
    memory.bytes(8, 4).set([2, 1, 15, 0])
    expect(ignoredSignals(memory, 8, 2, new Set([15, 1]))).toEqual(new Set([1, 2]))
    expect(ignoredSignals(memory, 0, 0, new Set([1]))).toEqual(new Set([1]))
    memory.bytes(8, 2).set([200, 1])
    expect(() => ignoredSignals(memory, 8, 1, new Set())).toThrow(expect.objectContaining({ errno: E.INVAL }))
  })
})

describe('the file actions of posix_spawn', () => {
  const file = (kind: string, path?: string): OpenFile => ({ kind, release: () => {}, ...path === undefined ? {} : { path } }) as unknown as OpenFile
  const action = (op: number, fd: number, source = 0) => ({ op, fd, source, path: '', lookup: 0, oflags: 0, rightsBase: 0n, rightsInheriting: 0n, fdflags: 0, fdflagsExt: 0 })

  it('copies, closes and moves the folder in order, leaving the folders a program starts with open', async () => {
    const table = new Descriptors()
    const input = file('stream')
    table.add(input)
    table.add(file('directory', '/work'), { minimum: 3, preopenName: '/' })
    table.add(file('directory', '/elsewhere'), { minimum: 4 })
    table.add(input, { minimum: 5, closeOnExec: true })
    const cwd = await applyActions({} as Call, [action(1, 7, 5), action(1, 5, 5), action(0, 3), action(0, 0), action(0, 99), action(4, 4)], table, '/')
    expect(cwd).toBe('/elsewhere')
    expect([...table.entries()].map(([fd, entry]) => [fd, entry.closeOnExec])).toEqual([[3, true], [4, false], [5, false], [7, false]])
    await expect(applyActions({} as Call, [action(1, 8, 40)], table, '/')).rejects.toMatchObject({ errno: E.BADF })
    await expect(applyActions({} as Call, [action(4, 5)], table, '/')).rejects.toMatchObject({ errno: E.NOTDIR })
  })

  it('reads an action of each kind from the program, and refuses more than it could hold', () => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1 }))
    memory.u8(64, 2)
    memory.u32(68, 10)
    memory.u32(76, 200)
    memory.u32(80, 3)
    memory.bytes(200, 3).set(new TextEncoder().encode('a/b'))
    memory.u16(64 + 50, 1)
    expect(fileActions(memory, 64, 1)).toMatchObject([{ op: 2, fd: 10, path: 'a/b', fdflagsExt: 1 }])
    expect(() => fileActions(memory, 64, 1 << 20)).toThrow(PathError)
    expect(fileActions(memory, 0, 5)).toEqual([])
  })
})

describe('exec in a vfork', () => {
  const calling = (kernel: Partial<Kernel>, borrowed: Process | undefined): Call => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1 }))
    memory.bytes(100, 1).set(new TextEncoder().encode('p'))
    const process = (borrowed ?? { pid: 1, cwd: '/', env: [] }) as Process
    // The thread is its parent's, lent to `borrowed`.
    return { kernel, process, thread: { borrowed, channel: { lend: vi.fn() }, process: { pid: 1, job: { signals: {} } } }, memory } as unknown as Call
  }
  const loaded = async () => ({ program: {}, args: ['p'] })

  it('starts the program as the borrowed child and gives the thread back to its parent with 0', async () => {
    const child = { pid: 2, cwd: '/', env: [] } as unknown as Process
    const replaceProgram = vi.fn(async () => {})
    const call = calling({ loadProgram: loaded, replaceProgram } as unknown as Kernel, child)
    expect(await (processesCalls.proc_exec4 as (...args: unknown[]) => unknown)(call, 100, 1, 0, 0, 0, 0, 0, 0, 0)).toBe(0)
    expect(replaceProgram).toHaveBeenCalledWith(child, {}, ['p'], [], call.thread)
    expect(call.thread.borrowed).toBeUndefined()
    expect(call.thread.channel.lend).toHaveBeenLastCalledWith(false)
  })

  it('answers nothing outside a vfork, and ends the program that an older form could not replace', async () => {
    const endProcess = vi.fn()
    const call = calling({ loadProgram: async () => { throw new PathError(E.NOENT) }, endProcess } as unknown as Kernel, undefined)
    expect(await (processesCalls.proc_exec as (...args: unknown[]) => unknown)(call, 100, 1, 100, 1)).toBe(NEVER)
    expect(endProcess).toHaveBeenCalledWith(call.process, { code: E.NOENT })
  })
})

describe('waiting when a signal arrives', () => {
  it('leaves the question as the program wrote it, since the C library asks it again', async () => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1 }))
    memory.u8(100, 1)
    memory.u32(104, 7)
    const child = { pid: 7, status: undefined } as unknown as Process
    const call = {
      kernel: {}, process: { children: new Set([child]) }, memory, thread: {},
      wait: async () => { throw new PathError(E.INTR) }
    } as unknown as Call
    await expect((processesCalls.proc_join as (...args: unknown[]) => Promise<number>)(call, 100, 0, 200)).rejects.toMatchObject({ errno: E.INTR })
    expect([memory.readU8(100), memory.readU32(104)]).toEqual([1, 7])
  })
})
