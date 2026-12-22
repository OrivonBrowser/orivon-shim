import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync, promises } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdEmptyFile, holdPickedDirectory, holdPickedFile, readdirPickedSync, readPickedSync, statPickedSync, writePickedSync, HOLD_LIMITS } from '../picked-sync.js'
import { resolvePickedPath } from '../picked-paths.js'
import type { DirectoryHandle, FileHandle } from '../../contracts/handles.js'

// The handles are over a real folder, so what is held and written is judged against what Node reads of the same files.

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

const stat = (at: string) => {
  const stats = statSync(at)
  return { size: stats.size, isFile: stats.isFile(), isDirectory: stats.isDirectory(), mtimeMs: stats.mtimeMs }
}

function fileHandle (at: string): FileHandle {
  return {
    id: at,
    closed: new Promise<void>(() => {}),
    close: async () => {},
    stat: async () => stat(at),
    read: async ({ position, length }: { position: number, length: number }) => new Uint8Array(readFileSync(at).subarray(position, position + length)),
    write: async ({ position, data }: { position: number, data: Uint8Array }) => {
      const before = readFileSync(at)
      const out = new Uint8Array(Math.max(before.length, position + data.length))
      out.set(before)
      out.set(data, position)
      writeFileSync(at, out)
      return data.length
    },
    truncate: async (length: number) => { await promises.truncate(at, length) },
    sync: async () => {}
  } as unknown as FileHandle
}

function directoryHandle (root: string): DirectoryHandle {
  const of = (path = ''): string => join(root, path)
  return {
    id: root,
    closed: new Promise<void>(() => {}),
    close: async () => {},
    readdir: async (path?: string) => readdirSync(of(path)),
    stat: async (path?: string) => stat(of(path)),
    readFile: async (path: string) => new Uint8Array(await promises.readFile(of(path))),
    writeFile: async (path: string, data: Uint8Array) => { await promises.writeFile(of(path), data) },
    mkdir: async (path: string, opts?: { recursive?: boolean }) => { await promises.mkdir(of(path), opts) },
    rm: async (path: string, opts?: { recursive?: boolean }) => { await promises.rm(of(path), opts) },
    rename: async (from: string, to: string) => { await promises.rename(of(from), of(to)) },
    open: async (path: string, flags: string) => {
      const handle = await promises.open(of(path), flags)
      await handle.close()
      return fileHandle(of(path))
    }
  } as unknown as DirectoryHandle
}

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
    const path = await holdPickedDirectory(directoryHandle(root), report, { fileBytes: 8, folderBytes: 8, entries: 4 })
    expect(readdirPickedSync(path)).toEqual(['a', 'b', 'sub'])
    expect(() => readdirPickedSync(`${path}/sub`)).toThrow(/ENOSYS.*fs\.promises\.readdir/)
    const read = ['a', 'b'].map((name) => codeOf(() => readPickedSync(`${path}/${name}`)))
    expect(read.sort()).toEqual(['ENOSYS', undefined])
    expect(statPickedSync(`${path}/b`)?.size).toBe(5)
  })
})
