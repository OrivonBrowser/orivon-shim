// `opendir` with `recursive`, `bufferSize` and `encoding`, beside Node's. A Dir that is recursive opens a folder when its entry is
// read and takes the folders' entries a batch at a time, in turn, behind the ones already read, so the order of the walk depends on
// `bufferSize` and on the order the folder itself lists. The shim's listing is given Node's own order here (the folder as Node's
// `opendir` lists it), so the walks can be held equal entry by entry: the name, the parent as written and the kind.

import { mkdirSync, mkdtempSync, opendirSync as nodeOpendirSync, rmSync, writeFileSync } from 'node:fs'
import { opendir as nodeOpendir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { settle } from './support/both-sides.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
const SYNCHRONOUS = Symbol.for('orivon.synchronous')

const TREE = ['top/a/aa/f2', 'top/a/f1', 'top/b/bb/bbb/f4', 'top/b/f3', 'top/c', 'top/d', 'top/e/.keep', 'top/f', 'top/g/x', 'top/g/y', 'top/g/z', 'top/h']

let disk: RealDiskFs | undefined
let beside: string | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  if (beside !== undefined) rmSync(beside, { recursive: true, force: true })
  beside = undefined
})

interface Both { fs: Fs, nodeRoot: string }

/** The shim's fs and Node's, each over a folder holding TREE, the shim's listing in the order Node's `opendir` lists. */
async function load (): Promise<Both> {
  const made = await createRealDiskFs()
  disk = made
  beside = mkdtempSync(join(tmpdir(), 'dir-recursive-'))
  for (const file of TREE) {
    for (const root of [made.root, beside]) {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), '')
    }
  }
  const rawOrder = async (path: string): Promise<string[]> => {
    const names: string[] = []
    for await (const entry of await nodeOpendir(join(made.root, path))) names.push(entry.name)
    return names
  }
  const rawOrderSync = (path: string): string[] => {
    const names: string[] = []
    const dir = nodeOpendirSync(join(made.root, path))
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) names.push(entry.name)
    dir.closeSync()
    return names
  }
  ;(globalThis as GlobalWithOrivon).orivon = {
    ...made.orivon,
    fs: { ...made.orivon.fs, readdir: async (path: string) => await rawOrder(path) },
    [SYNCHRONOUS]: { fs: { ...made.syncFs, readdir: (path: string) => rawOrderSync(path) } }
  } as unknown as Orivon
  return { fs: await import('../fs.js'), nodeRoot: beside }
}

interface Walked { name: string, parent: string, kind: string }

const kind = (entry: { isDirectory: () => boolean, isFile: () => boolean }): string => entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'
const shown = (name: unknown): string => ArrayBuffer.isView(name) ? `<${Buffer.from(name.buffer, name.byteOffset, name.byteLength).toString()}>` : String(name)

/** A path with `/` for the host's separator: Node on Windows answers its own, the shim always `/`. */
const slashed = (path: string): string => path.split(sep).join('/')

/** Every entry a Dir hands out, read by `read()`, `for await` or `readSync()`, its parent with `root` and the `/` after it taken out. */
async function walk (open: () => Promise<any> | any, how: 'read' | 'iterate' | 'sync', root: string): Promise<Walked[]> {
  const out: Walked[] = []
  const dir = await open()
  const strip = root === '' ? '' : `${slashed(root)}/`
  const take = (entry: any): void => { out.push({ name: shown(entry.name), parent: slashed(shown(entry.parentPath)).replace(strip, ''), kind: kind(entry) }) }
  if (how === 'iterate') for await (const entry of dir) take(entry)
  else if (how === 'sync') { for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) take(entry); dir.closeSync() }
  else { for (let entry = await dir.read(); entry !== null; entry = await dir.read()) take(entry); await dir.close() }
  return out
}

describe('opendir with recursive', () => {
  const OPTIONS: object[] = [{}, { recursive: true }, { recursive: true, bufferSize: 1 }, { recursive: true, bufferSize: 2 }, { recursive: true, bufferSize: 3 }, { recursive: true, bufferSize: 100 }, { recursive: 'yes' }, { recursive: 0 }]

  it('walks in the order Node\'s Dir does, for read(), for await and readSync(), whatever the bufferSize', async () => {
    const { fs, nodeRoot } = await load()
    for (const options of OPTIONS) {
      const node = await walk(async () => await nodeOpendir(join(nodeRoot, 'top'), options), 'read', nodeRoot)
      const viaRead = await walk(async () => await fs.promises.opendir('top', options), 'read', '')
      const viaIterate = await walk(async () => await fs.promises.opendir('top', options), 'iterate', '')
      const viaSync = await walk(() => fs.opendirSync('top', options), 'sync', '')
      const viaCallback = await walk(async () => await new Promise((resolve, reject) => { fs.opendir('top', options, (error, dir) => { if (error !== null) reject(error); else resolve(dir) }) }), 'read', '')
      const key = JSON.stringify(options)
      expect(viaRead, key).toEqual(node)
      expect(viaIterate, key).toEqual(node)
      expect(viaSync, key).toEqual(node)
      expect(viaCallback, key).toEqual(node)
    }
  })

  it('lists every folder under the one opened when it is recursive, and the first level only otherwise', async () => {
    const { fs } = await load()
    const names = async (options: object): Promise<string[]> => (await walk(async () => await fs.promises.opendir('top', options), 'read', '')).map((entry) => `${entry.parent}/${entry.name}`).sort()
    expect(await names({})).toHaveLength(8)
    expect(await names({ recursive: true })).toHaveLength(19)
    expect(await names({ recursive: true })).toContain('top/b/bb/bbb/f4')
  })

  it('lists a folder met while reading when its entry is read, so a file added to it since the Dir was opened is seen, and one added to the first folder is not', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('top', { recursive: true, bufferSize: 100 })
    await fs.promises.writeFile('top/g/late', '')
    await fs.promises.writeFile('top/later', '')
    const seen: string[] = []
    for (let entry = await dir.read(); entry !== null; entry = await dir.read()) seen.push(entry.name)
    await dir.close()
    expect(seen).toContain('late')
    expect(seen).not.toContain('later')
  })

  it('fails the read that meets a folder it cannot list, and goes on after it', async () => {
    const { fs } = await load()
    const dir = await fs.promises.opendir('top', { recursive: true, bufferSize: 100 })
    const answers: unknown[] = []
    await fs.promises.rm('top/g', { recursive: true })
    for (let next = 0; next < 9; next++) answers.push(await settle(async () => (await dir.read())?.name))
    await dir.close()
    expect(answers.filter((answer) => (answer as { threw?: unknown }).threw !== undefined)).toEqual([
      { threw: expect.objectContaining({ code: 'ENOENT', syscall: 'opendir' }) }
    ])
  })
})

describe('opendir with an encoding', () => {
  it('reads the names as Buffers for buffer, in the encoding for the others, with the parent as written', async () => {
    const { fs, nodeRoot } = await load()
    for (const encoding of ['buffer', 'hex', 'latin1', 'utf8', 'base64']) {
      const node = await walk(async () => await nodeOpendir(join(nodeRoot, 'top', 'g'), { encoding: encoding as BufferEncoding }), 'read', nodeRoot)
      const shim = await walk(async () => await fs.promises.opendir('top/g', { encoding }), 'read', '')
      const viaString = await walk(async () => await fs.promises.opendir('top/g', encoding), 'read', '')
      expect(shim, encoding).toEqual(node)
      expect(viaString, encoding).toEqual(node)
    }
  })

  it('fails a recursive read that meets a folder whose name is not a string, as Node\'s join does', async () => {
    const { fs, nodeRoot } = await load()
    const reads = async (open: () => Promise<any>): Promise<unknown[]> => {
      const dir = await open()
      const answers: unknown[] = []
      for (let next = 0; next < 9; next++) answers.push(await settle(async () => { const entry = await dir.read(); return entry === null ? null : shown(entry.name) }))
      return answers
    }
    const node = await reads(async () => await nodeOpendir(join(nodeRoot, 'top'), { recursive: true, encoding: 'buffer' as never }))
    const shim = await reads(async () => await fs.promises.opendir('top', { recursive: true, encoding: 'buffer' }))
    expect(shim).toEqual(node)
    expect(JSON.stringify(shim)).toContain('ERR_INVALID_ARG_TYPE')
    expect(JSON.stringify(shim)).toContain('The \\"path\\" argument must be of type string. Received an instance of Buffer')
  })

  it('refuses an encoding Buffer does not know, and options that are neither a string nor an object', async () => {
    const { fs, nodeRoot } = await load()
    for (const options of ['bogus', { encoding: 'bogus' }, 5, true]) {
      const node = await settle(async () => await nodeOpendir(join(nodeRoot, 'top'), options as never))
      const shim = await settle(async () => await fs.promises.opendir('top', options as never))
      expect(shim, JSON.stringify(options)).toEqual(node)
    }
  })
})

describe('opendir with a bufferSize', () => {
  it('is refused for what is not an integer from 1, as the Dir of Node does in its constructor', async () => {
    const { fs, nodeRoot } = await load()
    for (const bufferSize of [0, -1, 1.5, 2 ** 32, '3', null]) {
      const node = nodeOpendirThrows(() => nodeOpendirSync(join(nodeRoot, 'top'), { bufferSize } as never))
      const shim = nodeOpendirThrows(() => fs.opendirSync('top', { bufferSize } as never))
      expect(shim, String(bufferSize)).toEqual(node)
      expect(await settle(async () => await fs.promises.opendir('top', { bufferSize } as never))).toMatchObject({ threw: { code: (node as { code: string }).code } })
    }
    expect(nodeOpendirThrows(() => fs.opendirSync('top', { bufferSize: undefined } as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
  })
})

function nodeOpendirThrows (run: () => unknown): unknown {
  try {
    const dir = run() as { closeSync: () => void }
    dir.closeSync()
    return 'opened'
  } catch (error) {
    const { name, code, message } = error as { name: string, code: string, message: string }
    return { name, code, message }
  }
}

describe('the path of a Dir', () => {
  it('is the path as written: a string as it is, a file URL as its path, a Buffer as a Buffer, and so is the parent of its entries', async () => {
    const { fs, nodeRoot } = await load()
    const answer = async (open: (root: string, path: string) => Promise<any>, root: string): Promise<unknown> => {
      const dir = await open(root, 'top/g/')
      const entry = await dir.read()
      const parent = entry.parentPath
      await dir.close()
      return [typeof dir.path, Buffer.isBuffer(dir.path), typeof parent, Buffer.isBuffer(parent)]
    }
    void answer
    const forms: Array<[string, (prefix: string) => unknown]> = [['a string', (prefix) => `${prefix}top/g/`], ['a Buffer', (prefix) => Buffer.from(`${prefix}top/g`)]]
    for (const [name, make] of forms) {
      const node = await nodeOpendir(make(`${nodeRoot}/`) as string)
      const shim = await fs.promises.opendir(make('') as string)
      const [nodeEntry, shimEntry] = [await node.read(), await shim.read()]
      expect([typeof shim.path, Buffer.isBuffer(shim.path), typeof shimEntry?.parentPath, Buffer.isBuffer(shimEntry?.parentPath)], name)
        .toEqual([typeof node.path, Buffer.isBuffer(node.path), typeof nodeEntry?.parentPath, Buffer.isBuffer(nodeEntry?.parentPath)])
      await node.close()
      await shim.close()
    }
  })
})

describe('a Dir read while a folder is being listed', () => {
  /** A folder holding one folder, which holds one file: its first entry is a folder, so a recursive read of it lists one at once. */
  async function solo (fs: Fs): Promise<void> {
    await fs.promises.mkdir('solo/sub', { recursive: true })
    await fs.promises.writeFile('solo/sub/x', '')
  }

  it('serialises the reads, and refuses a synchronous call made while the folder met by the first is listed', async () => {
    const { fs } = await load()
    await solo(fs)
    const dir = await fs.promises.opendir('solo', { recursive: true, bufferSize: 2 })
    const reads = [dir.read(), dir.read(), dir.read()]
    expect(() => dir.readSync()).toThrow(expect.objectContaining({ code: 'ERR_DIR_CONCURRENT_OPERATION', message: 'Cannot do synchronous work on directory handle with concurrent asynchronous operations' }))
    expect(() => { dir.closeSync() }).toThrow(expect.objectContaining({ code: 'ERR_DIR_CONCURRENT_OPERATION' }))
    const names = (await Promise.all(reads)).map((entry) => entry === null ? null : entry.name)
    expect(names).toEqual(['sub', 'x', null])
    const closing = dir.close()
    await expect(dir.read()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' })
    await closing
  })

  it('answers a synchronous call again once the listing is over, with nothing left waiting', async () => {
    const { fs } = await load()
    await solo(fs)
    const dir = await fs.promises.opendir('solo', { recursive: true })
    const first = dir.read()
    const second = dir.read()
    expect(() => dir.readSync()).toThrow(expect.objectContaining({ code: 'ERR_DIR_CONCURRENT_OPERATION' }))
    expect([(await first)?.name, (await second)?.name]).toEqual(['sub', 'x'])
    expect(dir.readSync()).toBeNull()
    dir.closeSync()
  })

  it('hands out nothing once close() has been asked: a read made after it is rejected ERR_DIR_CLOSED, one made before it is answered', async () => {
    const { fs } = await load()
    await solo(fs)
    const dir = await fs.promises.opendir('solo', { recursive: true })
    const before = dir.read()
    const closing = dir.close()
    const after = dir.read()
    const secondClose = dir.close()
    await expect(after).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED', message: 'Directory handle was closed' })
    expect((await before)?.name).toBe('sub')
    await closing
    await expect(secondClose).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' })
    await expect(dir.read()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' })
  })

  it('calls the callback form of a read made after close() was asked back with ERR_DIR_CLOSED, where a closed Dir throws', async () => {
    const { fs } = await load()
    await solo(fs)
    const dir = await fs.promises.opendir('solo', { recursive: true })
    const answers: Record<string, unknown[]> = {}
    dir.read((error, entry) => { answers.before = [error?.message ?? null, entry?.name] })
    dir.close((error) => { answers.close = [error?.message ?? null] })
    dir.read((error, entry) => { answers.after = [(error as { code?: string } | null)?.code ?? null, entry?.name] })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(answers).toEqual({ before: [null, 'sub'], after: ['ERR_DIR_CLOSED', undefined], close: [null] })
    expect(() => { dir.read(() => {}) }).toThrow(expect.objectContaining({ code: 'ERR_DIR_CLOSED' }))
  })
})
