// What a kernel asks of the person's picks (../../worker/picked-client.ts) answered by the page's side
// (../../child-process/picked-serve.ts), over a pick of a real folder whose handle records what it is asked.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DirectoryHandle } from '../../../contracts/handles.js'
import { registerPickedDirectory, registerPickedFile, resolvePickedPath } from '../../../shim-electron/picked-paths.js'
import { directoryHandle, fileHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { createPickedServer, type PickedServer } from '../../child-process/picked-serve.js'
import type { StoreFs } from '../../fs/link-store.js'
import { Nodes } from '../kernel/vfs/nodes.js'
import { createPickedChannel, type PickedChannel } from '../../worker/picked-client.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let folder = ''
let asked: string[] = []
let server: PickedServer
let channel: PickedChannel
let fs: StoreFs
const own = new Proxy({}, { get: (_target, name) => async () => { throw new Error(`the app's own files were asked: ${String(name)}`) } }) as StoreFs

/** Both ends of the child's message channel, which copies what crosses as a Worker's does. */
function connect (): void {
  channel = createPickedChannel((call) => { server.receive(structuredClone(call)) })
  server = createPickedServer((reply) => { channel.receive(structuredClone(reply)) })
  fs = channel.fs(own)
}

/** A pick of `folder` that can be given back, and records each call. */
function pick (): { key: string, revoke: () => void } {
  let give: () => void = () => {}
  const closed = new Promise<void>((resolve) => { give = resolve })
  const real = directoryHandle(folder)
  const recording = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value !== 'function'
    ? value
    : async (...args: unknown[]) => { asked.push(name); return await (value as (...given: unknown[]) => Promise<unknown>)(...args) }]))
  const path = registerPickedDirectory({ ...recording, closed } as unknown as DirectoryHandle)
  return { key: path.slice(1), revoke: give }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'picked-channel-'))
  mkdirSync(join(folder, 'inner'))
  writeFileSync(join(folder, 'inner', 'a.txt'), 'alpha')
  asked = []
  connect()
})
afterEach(() => { server.dispose(); rmSync(folder, { recursive: true, force: true }) })

describe('a kernel\'s calls on what the person picked', () => {
  it('reads, writes, lists and renames through the pick\'s own handle', async () => {
    const { key } = pick()
    expect(await fs.readdir(`${key}/inner`)).toEqual(['a.txt'])
    expect((await fs.stat(`${key}/inner/a.txt`)).size).toBe(5)
    const file = await fs.open(`${key}/inner/b.txt`, 'wx+')
    await file.write({ position: 0, data: new TextEncoder().encode('beta') })
    expect(new TextDecoder().decode(await file.read({ position: 1, length: 2 }))).toBe('et')
    await file.truncate(2)
    await file.close()
    await fs.rename(`${key}/inner/b.txt`, `${key}/c.txt`)
    expect(readFileSync(join(folder, 'c.txt'), 'utf8')).toBe('be')
    expect(asked).toContain('rename')
  })

  it('lists the picks that are alive, and one made while the program runs', async () => {
    const first = pick()
    const list = async (): Promise<readonly string[]> => await fs.readdir('orivon/picked')
    expect(await list()).toContain(first.key.split('/')[2])
    const second = registerPickedFile(fileHandle(join(folder, 'inner', 'a.txt')), 'a.txt')
    expect(await list()).toContain(second.split('/')[3])
    expect(await fs.readdir(second.slice(1, second.lastIndexOf('/')))).toEqual(['a.txt'])
  })

  it('opens a folder, the list of picks among them, and appends where a picked file ends', async () => {
    const { key } = pick()
    for (const path of ['orivon/picked', key, `${key}/inner`]) {
      const open = await fs.open(path, 'r')
      expect((await open.stat()).isDirectory).toBe(true)
      await open.close()
    }
    const only = registerPickedFile(fileHandle(join(folder, 'inner', 'a.txt')), 'a.txt').slice(1)
    const file = await fs.open(only, 'a')
    await file.write({ position: 0, data: new TextEncoder().encode('bet') })
    await file.close()
    expect(readFileSync(join(folder, 'inner', 'a.txt'), 'utf8')).toBe('alphabet')
  })

  it('numbers a file the same however often its folder is picked', () => {
    const nodes = new Nodes()
    expect(nodes.inoOf(`${pick().key}/inner/a.txt`)).toBe(nodes.inoOf(`${pick().key}/inner/a.txt`))
  })

  it('is EXDEV to move out of a pick or between two, and never reaches another path', async () => {
    const [one, two] = [pick(), pick()]
    await expect(fs.rename(`${one.key}/inner/a.txt`, 'taken')).rejects.toMatchObject({ code: 'EXDEV' })
    await expect(fs.rename(`${one.key}/inner/a.txt`, `${two.key}/a.txt`)).rejects.toMatchObject({ code: 'EXDEV' })
    await expect(fs.stat('orivon/picked/0123456789abcdef/a')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(readFileSync(join(folder, 'inner', 'a.txt'), 'utf8')).toBe('alpha')
  })

  it('answers ENOENT for a path and EIO for an open file of a pick given back', async () => {
    const { key, revoke } = pick()
    const file = await fs.open(`${key}/inner/a.txt`, 'r')
    revoke()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(resolvePickedPath(`/${key}`)?.status).toBe('stale')
    await expect(fs.stat(`${key}/inner/a.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(file.read({ position: 0, length: 1 })).rejects.toMatchObject({ code: 'EIO' })
    await file.close()
  })

  it('fails what waits, and what comes after, once the page is gone', async () => {
    const { key } = pick()
    const file = await fs.open(`${key}/inner/a.txt`, 'r')
    const waiting = fs.stat(`${key}/inner`)
    channel.receive({ type: 'kernel-picks-gone' })
    await expect(waiting).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(file.stat()).rejects.toMatchObject({ code: 'EIO' })
    await expect(fs.readdir(key)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('what a program sees of the picks beside the app\'s own files', () => {
  let app = ''
  beforeEach(async () => {
    app = mkdtempSync(join(tmpdir(), 'picked-app-'))
    writeFileSync(join(app, 'own.txt'), 'own')
    fs = channel.fs((await createRealDiskFs(app)).orivon.fs as StoreFs)
  })
  afterEach(() => { rmSync(app, { recursive: true, force: true }) })

  const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

  it('reads a picked file at the path the page has for it, as often as it is opened', async () => {
    const path = registerPickedFile(fileHandle(join(folder, 'inner', 'a.txt')), 'a.txt').slice(1)
    expect(await fs.stat(path)).toMatchObject({ size: 5, isFile: true })
    for (let time = 0; time < 2; time++) {
      const handle = await fs.open(path, 'r')
      expect(text(await handle.read({ position: 2, length: 3 }))).toBe('pha')
      await handle.close()
    }
    expect(text(await fs.readFile(path))).toBe('alpha')
  })

  it('is no other file or id of a picked file, and nothing to remove or move', async () => {
    const path = registerPickedFile(fileHandle(join(folder, 'inner', 'a.txt')), 'a.txt').slice(1)
    const above = path.slice(0, path.lastIndexOf('/'))
    expect(await fs.readdir(above)).toEqual(['a.txt'])
    expect(await fs.stat(above)).toMatchObject({ isDirectory: true })
    await expect(fs.stat(`${above}/other.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.rm(path)).rejects.toThrow()
    await expect(fs.rename(path, 'mine.txt')).rejects.toMatchObject({ code: 'EXDEV' })
    await expect(fs.rename('own.txt', path)).rejects.toMatchObject({ code: 'EXDEV' })
    expect(readFileSync(join(folder, 'inner', 'a.txt'), 'utf8')).toBe('alpha')
  })

  it('makes and removes inside a picked folder, and neither removes it nor leaves it', async () => {
    const { key } = pick()
    await fs.mkdir(`${key}/new`)
    await fs.writeFile(`${key}/new/b.txt`, new TextEncoder().encode('b'))
    expect(readFileSync(join(folder, 'new', 'b.txt'), 'utf8')).toBe('b')
    await fs.rm(`${key}/inner`, { recursive: true })
    expect([...await fs.readdir(key)]).toEqual(['new'])
    await expect(fs.stat(`${key}/../own.txt`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.rm(key, { recursive: true })).rejects.toThrow()
  })

  it('has the folders above every pick in the kernel, and leaves every other path the app\'s own', async () => {
    const path = registerPickedFile(fileHandle(join(folder, 'inner', 'a.txt')), 'a.txt')
    const vfs = new Vfs(fs)
    for (const above of ['/orivon/picked', path.slice(0, path.lastIndexOf('/'))]) expect((await vfs.stat('/', above, true, undefined)).size).toBe(0n)
    expect((await vfs.stat('/', path, true, undefined)).size).toBe(5n)
    expect(text(await fs.readFile('own.txt'))).toBe('own')
    await fs.mkdir('orivon/kept', { recursive: true })
    await fs.writeFile('orivon/kept/made.txt', new TextEncoder().encode('made'))
    await fs.rename('orivon/kept/made.txt', 'orivon/kept/moved.txt')
    expect(readFileSync(join(app, 'orivon/kept/moved.txt'), 'utf8')).toBe('made')
  })
})
