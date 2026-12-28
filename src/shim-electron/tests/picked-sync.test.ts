import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdEmptyFile, holdPickedDirectory, holdPickedFile, readdirPickedSync, readPickedSync, statPickedSync, writePickedSync, HOLD_LIMITS } from '../picked-sync.js'
import { resolvePickedPath } from '../picked-paths.js'
import type { DirectoryHandle, FileHandle } from '../../contracts/handles.js'
import { directoryHandle, fileHandle, stat } from './support/disk-handles.js'

const made: string[] = []
function folder (files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'picked-sync-'))
  made.push(root)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}
afterEach(() => { for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true }) })

const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes)
const bytes = (value: string): Uint8Array => new TextEncoder().encode(value)
const codeOf = (run: () => unknown): string | undefined => {
  try { run() } catch (error) { return (error as { code?: string }).code }
  return undefined
}
const report = vi.fn()
/** The handle the table of picks holds for `path`: what an asynchronous call reaches. */
function held<T> (path: string): T {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') throw new Error('no pick')
  return resolved.entry.handle as T
}

describe('a picked file', () => {
  it('is read, stated and listed at once, as Node reads the file', async () => {
    const root = folder({ 'a.txt': 'hello' })
    const path = await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report)
    expect(text(readPickedSync(path))).toBe('hello')
    expect(statPickedSync(path)).toEqual(stat(join(root, 'a.txt')))
    const parent = path.slice(0, path.lastIndexOf('/'))
    expect(readdirPickedSync(parent)).toEqual(['a.txt'])
    expect(statPickedSync(parent)?.isDirectory).toBe(true)
    expect(codeOf(() => readPickedSync(parent))).toBe(codeOf(() => readFileSync(root)))
    expect(codeOf(() => readdirPickedSync(path))).toBe(codeOf(() => readdirSync(join(root, 'a.txt'))))
    expect(codeOf(() => statPickedSync(`${parent}/other`))).toBe('ENOENT')
    expect(codeOf(() => writePickedSync(`${parent}/other`, bytes('x')))).toBe('EACCES')
  })

  it('answers for no path outside the picked root', () => {
    expect([readPickedSync('/orivon/app/x'), statPickedSync('x'), readdirPickedSync('/tmp'), writePickedSync('/x', bytes(''))])
      .toEqual([undefined, undefined, undefined, false])
    expect(codeOf(() => readPickedSync('/orivon/picked/0000/x'))).toBe('ENOENT')
  })

  it('takes a write at once, carries it out behind in order, and an asynchronous call waits for it', async () => {
    const root = folder({ 'a.txt': 'a long first content' })
    const path = await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report)
    expect(writePickedSync(path, bytes('one'))).toBe(true)
    writePickedSync(path, bytes('two'))
    expect(text(readPickedSync(path))).toBe('two')
    expect(statPickedSync(path)?.size).toBe(3)
    expect((await held<FileHandle>(path).stat()).size).toBe(3)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('two')
  })

  it('sees what an asynchronous write made of it', async () => {
    const root = folder({ 'a.txt': 'abc' })
    const path = await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report)
    const handle = held<FileHandle>(path)
    await handle.write({ position: 3, data: bytes('def') })
    expect(text(readPickedSync(path))).toBe('abcdef')
    await handle.truncate(2)
    await handle.write({ position: 4, data: bytes('z') })
    expect(Array.from(readPickedSync(path) ?? [])).toEqual(Array.from(readFileSync(join(root, 'a.txt'))))
  })

  it('past the size it holds its size and not its bytes, naming the asynchronous call', async () => {
    const root = folder({ 'big.bin': '0123456789' })
    const path = await holdPickedFile(fileHandle(join(root, 'big.bin')), 'big.bin', report, { ...HOLD_LIMITS, fileBytes: 4 })
    expect(statPickedSync(path)?.size).toBe(10)
    expect(() => readPickedSync(path)).toThrow(/ENOSYS.*fs\.promises\.readFile/)
  })

  it('reports a write that fails and throws it from the next write', async () => {
    const root = folder({ 'a.txt': 'x' })
    const handle = fileHandle(join(root, 'a.txt'))
    const failure = new Error('no room')
    const path = await holdPickedFile({ ...handle, sync: async () => { throw failure } }, 'a.txt', report)
    writePickedSync(path, bytes('y'))
    await held<FileHandle>(path).stat()
    await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(expect.stringContaining('failed'), failure) })
    expect(() => writePickedSync(path, bytes('z'))).toThrow(failure)
    expect(writePickedSync(path, bytes('z'))).toBe(true)
  })

  it('writes all of what it was given, however little each write takes', async () => {
    const root = folder({ 'a.txt': 'x' })
    const handle = fileHandle(join(root, 'a.txt'))
    const few: FileHandle['write'] = async ({ position, data }) => await handle.write({ position, data: data.subarray(0, 4) })
    const path = await holdPickedFile({ ...handle, write: few }, 'a.txt', report)
    writePickedSync(path, bytes('ten bytes!'))
    await held<FileHandle>(path).stat()
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('ten bytes!')
  })

  it('reports a write that takes nothing more as a disk with no space left', async () => {
    const root = folder({ 'a.txt': 'x' })
    const handle = fileHandle(join(root, 'a.txt'))
    const path = await holdPickedFile({ ...handle, write: async () => 0 }, 'a.txt', report)
    writePickedSync(path, bytes('y'))
    await held<FileHandle>(path).stat()
    await vi.waitFor(() => { expect(report).toHaveBeenCalledWith(expect.stringContaining('failed'), expect.objectContaining({ platformCode: 'ENOSPC' })) })
    expect(() => writePickedSync(path, bytes('z'))).toThrow(/no space/)
  })

  it('holds no byte of an asynchronous write that the file did not take', async () => {
    const root = folder({ 'a.txt': 'abc' })
    const handle = fileHandle(join(root, 'a.txt'))
    const path = await holdPickedFile({ ...handle, write: async ({ position, data }) => await handle.write({ position, data: data.subarray(0, 1) }) }, 'a.txt', report)
    expect(await held<FileHandle>(path).write({ position: 3, data: bytes('def') })).toBe(1)
    expect(() => readPickedSync(path)).toThrow(/EAGAIN/)
  })

  it.each(['write', 'truncate'] as const)('keeps nothing of a read made in the background that a %s overtook', async (how) => {
    const root = folder({ 'a.txt': 'old content' })
    const handle = fileHandle(join(root, 'a.txt'))
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow = { ...handle, read: async (opts: Parameters<FileHandle['read']>[0]) => { const read = await handle.read(opts); await gate; return read } }
    const path = await holdPickedFile(slow, 'a.txt', report, HOLD_LIMITS, false)
    expect(() => readPickedSync(path)).toThrow(/EAGAIN/)
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    const file = held<FileHandle>(path)
    const changed = how === 'write' ? file.write({ position: 0, data: bytes('NEW') }) : file.truncate(3)
    release()
    await changed
    await vi.waitFor(() => { expect(text(readPickedSync(path))).toBe(how === 'write' ? 'NEW content' : 'old') })
  })

  it('a file made empty for a save is there at once', () => {
    const root = folder({ 'out': '' })
    const path = holdEmptyFile(fileHandle(join(root, 'out')), 'out', report)
    expect(statPickedSync(path)?.size).toBe(0)
    expect(text(readPickedSync(path))).toBe('')
  })
})

describe('a picked folder', () => {
  const files = { 'a.txt': 'A', 'sub/b.txt': 'BB', 'sub/deep/c.txt': 'CCC' }

  it('is listed and read all through, as Node does', async () => {
    const root = folder(files)
    const path = await holdPickedDirectory(directoryHandle(root), report)
    for (const at of ['', '/sub', '/sub/deep']) expect(readdirPickedSync(`${path}${at}`)).toEqual(readdirSync(join(root, at)).sort())
    for (const at of Object.keys(files)) expect(text(readPickedSync(`${path}/${at}`))).toBe(readFileSync(join(root, at), 'utf8'))
    for (const at of ['nope', 'a.txt/x', 'sub']) expect(codeOf(() => readPickedSync(`${path}/${at}`)) !== undefined).toBe(true)
    expect(codeOf(() => readPickedSync(`${path}/sub`))).toBe('EISDIR')
    expect(codeOf(() => readPickedSync(`${path}/nope`))).toBe('ENOENT')
  })

  it('writes a new file and an old one, and refuses what Node refuses', async () => {
    const root = folder(files)
    const path = await holdPickedDirectory(directoryHandle(root), report)
    writePickedSync(`${path}/sub/new.txt`, bytes('new'))
    writePickedSync(`${path}/a.txt`, bytes('again'))
    expect(readdirPickedSync(`${path}/sub`)).toContain('new.txt')
    await held<DirectoryHandle>(path).readdir()
    expect([readFileSync(join(root, 'sub/new.txt'), 'utf8'), readFileSync(join(root, 'a.txt'), 'utf8')]).toEqual(['new', 'again'])
    expect(codeOf(() => writePickedSync(`${path}/none/x`, bytes('')))).toBe(codeOf(() => writeFileSync(join(root, 'none/x'), '')))
    expect(codeOf(() => writePickedSync(`${path}/sub`, bytes('')))).toBe(codeOf(() => writeFileSync(join(root, 'sub'), '')))
  })

  it('follows what asynchronous calls change', async () => {
    const root = folder(files)
    const path = await holdPickedDirectory(directoryHandle(root), report)
    const handle = held<DirectoryHandle>(path)
    await handle.mkdir('made/in', { recursive: true })
    await handle.writeFile('made/in/x', bytes('x'))
    await handle.rename('a.txt', 'made/a.txt')
    await handle.rm('sub', { recursive: true })
    await (await handle.open('made/y', 'w')).write({ position: 0, data: bytes('why') })
    expect(readdirPickedSync(path)).toEqual(readdirSync(root).sort())
    expect(readdirPickedSync(`${path}/made`)).toEqual(readdirSync(join(root, 'made')).sort())
    expect(text(readPickedSync(`${path}/made/a.txt`))).toBe('A')
    expect(text(readPickedSync(`${path}/made/y`))).toBe('why')
    await expect(handle.rm('nope')).rejects.toThrow()
    await expect(handle.rename('made/a.txt', 'gone/a.txt')).rejects.toThrow()
    expect(text(readPickedSync(`${path}/made/a.txt`))).toBe('A')
  })

  it('lists no further than its entries and keeps no more than its bytes', async () => {
    const root = folder({ 'a': '12345', 'b': '12345', 'sub/x': '1', 'sub/y': '2' })
    const path = await holdPickedDirectory(directoryHandle(root), report, { ...HOLD_LIMITS, fileBytes: 8, folderBytes: 8, entries: 4 })
    expect(readdirPickedSync(path)).toEqual(['a', 'b', 'sub'])
    expect(() => readdirPickedSync(`${path}/sub`)).toThrow(/ENOSYS.*fs\.promises\.readdir/)
    const read = ['a', 'b'].map((name) => codeOf(() => readPickedSync(`${path}/${name}`)))
    // The one past the folder's bytes is read when it is asked for.
    expect(read.sort()).toEqual(['EAGAIN', undefined])
    await vi.waitFor(() => { expect(['a', 'b'].map((name) => text(readPickedSync(`${path}/${name}`)))).toEqual(['12345', '12345']) })
    expect(statPickedSync(`${path}/b`)?.size).toBe(5)
  })
})
