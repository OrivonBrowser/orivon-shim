// Symbolic links kept by the shim itself (fs/links.ts): a zero-length file at the link's path and an entry in a table at
// the app's root. These run the shim's `fs` over a real temporary directory (tests/support/real-disk-fs.ts), so what a
// link leaves on disk is read back off the disk, and a second module instance over the same directory is a second realm.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { LINK_TABLE } from '../links.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Coded = Error & { code?: string, errno?: number, syscall?: string, path?: string, dest?: string }

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

interface Loaded {
  readonly fs: Fs
  readonly disk: RealDiskFs
  /** Every orivon.fs call, as `member path`. */
  readonly calls: string[]
}

/** The shim's fs over a fresh folder; `twin` adds the synchronous channel of a Worker (with `open`) or of the page (without). */
async function load (twin?: 'worker' | 'page'): Promise<Loaded> {
  const made = await createRealDiskFs()
  disk = made
  const calls: string[] = []
  const fs = Object.fromEntries(Object.entries(made.orivon.fs).map(([name, member]) => [
    name,
    typeof member === 'function'
      ? (...args: unknown[]) => { calls.push(`${name} ${String(args[0])}`); return (member as (...a: unknown[]) => unknown)(...args) }
      : member
  ]))
  const { open: _open, ...pageTwin } = made.syncFs
  const channel = twin === undefined ? {} : { [SYNCHRONOUS]: { fs: twin === 'worker' ? made.syncFs : pageTwin } }
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, fs, ...channel } as unknown as Orivon
  return { fs: await import('../fs.js'), disk: made, calls }
}

/** A second realm: a new instance of the shim over the same orivon, with a table of its own in memory. */
async function anotherRealm (): Promise<Fs> {
  vi.resetModules()
  return await import('../fs.js')
}

async function failure (run: () => unknown): Promise<Coded> {
  try {
    await run()
  } catch (error) {
    return error as Coded
  }
  throw new Error('did not fail')
}

/** The links the table file holds, read off the disk. */
async function tableOnDisk (made: RealDiskFs): Promise<Record<string, string>> {
  return (JSON.parse(await made.readRealFile(LINK_TABLE)) as { links: Record<string, string> }).links
}

const text = async (fs: Fs, path: string): Promise<string> => await fs.promises.readFile(path, 'utf8') as string

/** `readdirSync(path, { withFileTypes: true })`, as the entries it gives. */
const listed = (fs: Fs, path: string): Array<{ name: string, isSymbolicLink: () => boolean }> =>
  fs.readdirSync(path, { withFileTypes: true } as never) as unknown as Array<{ name: string, isSymbolicLink: () => boolean }>

describe("a program's way with links: the sequence a drive library makes", () => {
  it('symlink, lstat, readlink, a listing, and unlink that leaves the target', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.mkdir('drive/docs', { recursive: true })
    await fs.promises.writeFile('drive/docs/a.txt', 'alpha')
    await fs.promises.symlink('docs/a.txt', 'drive/latest', 'file')

    const link = await fs.promises.lstat('drive/latest')
    expect(link.isSymbolicLink()).toBe(true)
    expect(link.isFile()).toBe(false)
    expect(link.isDirectory()).toBe(false)
    expect(link.size).toBe('docs/a.txt'.length)
    expect(link.mode).toBe(0o120777)
    expect(await fs.promises.readlink('drive/latest')).toBe('docs/a.txt')

    const dir = await fs.promises.opendir('drive')
    const seen: Record<string, boolean> = {}
    for (let entry = await dir.read(); entry !== null; entry = await dir.read()) seen[entry.name] = entry.isSymbolicLink()
    await dir.close()
    expect(seen).toEqual({ docs: false, latest: true })

    await fs.promises.unlink('drive/latest')
    expect(await text(fs, 'drive/docs/a.txt')).toBe('alpha')
    expect(await made.existsOnDisk('drive/latest')).toBe(false)
    expect(await failure(async () => await fs.promises.lstat('drive/latest'))).toMatchObject({ code: 'ENOENT' })
    expect(await tableOnDisk(made)).toEqual({})
  })

  it('leaves a zero-length file where the link is, and the table at the app\'s root, for everything else to see', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.symlink('elsewhere', 'l')
    expect(await made.readRealFile('l')).toBe('')
    expect(await tableOnDisk(made)).toEqual({ l: 'elsewhere' })
    // The app's root cannot be listed, so the table that lives there is never in a listing.
    expect(await failure(async () => await fs.promises.readdir('.'))).toMatchObject({ code: 'EACCES' })
    expect(await failure(async () => await fs.promises.readdir(VIRTUAL_ROOT))).toMatchObject({ code: 'EACCES' })
    expect(await failure(async () => await fs.promises.opendir('.'))).toMatchObject({ code: 'EACCES' })
  })

  it('listing with file types calls a link a link, and neither a file nor a folder', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('d/f', 'x')
    await fs.promises.symlink('f', 'd/l')
    const kinds = Object.fromEntries((await fs.promises.readdir('d', { withFileTypes: true })).map((entry) =>
      [entry.name, [entry.isFile(), entry.isDirectory(), entry.isSymbolicLink()]]))
    expect(kinds).toEqual({ f: [true, false, false], l: [false, false, true] })
  })
})

describe('following a link', () => {
  it('readFile and stat go to the target, a link to a file and a link to a folder alike', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('real/inner', { recursive: true })
    await fs.promises.writeFile('real/inner/f.txt', 'hello')
    await fs.promises.symlink('real/inner/f.txt', 'to-file')
    await fs.promises.symlink('real', 'to-folder')

    expect(await text(fs, 'to-file')).toBe('hello')
    expect((await fs.promises.stat('to-file')).isFile()).toBe(true)
    expect((await fs.promises.stat('to-file')).size).toBe(5)
    expect((await fs.promises.stat('to-folder')).isDirectory()).toBe(true)
    expect(await fs.promises.readdir('to-folder')).toEqual(['inner'])
    expect((await fs.promises.lstat('to-folder')).isDirectory()).toBe(false)
  })

  it('follows a link in the middle of a path, and several in a row', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('real/inner', { recursive: true })
    await fs.promises.writeFile('real/inner/f.txt', 'deep')
    await fs.promises.symlink('real', 'one')
    await fs.promises.symlink('one/inner', 'two')
    expect(await text(fs, 'two/f.txt')).toBe('deep')
    expect(await text(fs, `${VIRTUAL_ROOT}/two/f.txt`)).toBe('deep')
    expect((await fs.promises.stat('two')).isDirectory()).toBe(true)
  })

  it('follows a link however the path is spelled: absolute, with dots, doubled slashes, or climbing out of the root folder and back in', async () => {
    const { fs } = await load('worker')
    await fs.promises.mkdir('real')
    await fs.promises.writeFile('real/f.txt', 'spelled')
    await fs.promises.symlink('real', 'lk')
    for (const path of ['lk/f.txt', './lk/./f.txt', 'lk//f.txt', `${VIRTUAL_ROOT}/lk/f.txt`, `${VIRTUAL_ROOT}/../app/lk/f.txt`, `${VIRTUAL_ROOT}//lk/../lk/f.txt`, 'nothing/../lk/f.txt']) {
      expect(await text(fs, path), path).toBe('spelled')
      expect(fs.readFileSync(path, 'utf8'), path).toBe('spelled')
    }
  })

  it('a relative target is the link\'s folder\'s, an absolute one is a guest path, and a `..` after a link is its target\'s parent', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('a/b', { recursive: true })
    await fs.promises.writeFile('a/b/f.txt', 'one')
    await fs.promises.writeFile('a/g.txt', 'two')
    await fs.promises.writeFile('top.txt', 'three')
    await fs.promises.symlink('../g.txt', 'a/b/up')
    await fs.promises.symlink(`${VIRTUAL_ROOT}/top.txt`, 'abs')
    await fs.promises.symlink('a/b', 'deep')
    expect(await text(fs, 'a/b/up')).toBe('two')
    expect(await text(fs, 'abs')).toBe('three')
    expect(await fs.promises.readdir('deep/..')).toEqual(['b', 'g.txt'])
    expect(await text(fs, 'deep/../g.txt')).toBe('two')
  })

  it('writes and makes folders through a link, and copies a link as its target\'s content', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.mkdir('real')
    await fs.promises.symlink('real', 'folder')
    await fs.promises.mkdir('folder/made')
    await fs.promises.writeFile('folder/made/f.txt', 'through')
    await fs.promises.symlink('real/made/f.txt', 'file')
    await fs.promises.appendFile('file', '!')
    expect(await made.readRealFile('real/made/f.txt')).toBe('through!')
    await fs.promises.copyFile('file', 'copy.txt')
    expect(await made.readRealFile('copy.txt')).toBe('through!')
    expect((await fs.promises.lstat('copy.txt')).isSymbolicLink()).toBe(false)
    await fs.promises.cp('folder', 'copied', { recursive: true })
    expect(await made.readRealFile('copied/made/f.txt')).toBe('through!')
  })

  it('realpath, access and existsSync follow it', async () => {
    const { fs } = await load('worker')
    await fs.promises.mkdir('real')
    await fs.promises.writeFile('real/f', 'x')
    await fs.promises.symlink('real', 'lk')
    await fs.promises.symlink('missing', 'dangling')
    expect(await fs.promises.realpath('lk/f')).toBe(`${VIRTUAL_ROOT}/real/f`)
    expect(fs.realpathSync('lk')).toBe(`${VIRTUAL_ROOT}/real`)
    await expect(fs.promises.access('lk/f')).resolves.toBeUndefined()
    expect(fs.existsSync('lk/f')).toBe(true)
    expect(fs.existsSync('dangling')).toBe(false)
    expect(await failure(async () => await fs.promises.realpath('dangling'))).toMatchObject({ code: 'ENOENT' })
  })

  it('the streams read and write through one', async () => {
    const { fs } = await load()
    await fs.promises.writeFile('target.txt', 'streamed')
    await fs.promises.symlink('target.txt', 'lk')
    const chunks: Uint8Array[] = []
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream('lk')
      stream.on('data', (chunk) => chunks.push(chunk as Uint8Array))
      stream.on('end', resolve)
      stream.on('error', reject)
    })
    expect(Buffer.concat(chunks).toString()).toBe('streamed')
  })
})

describe('a link that leads nowhere, in a loop, or out of the app\'s files', () => {
  it('a dangling link is ENOENT to stat and readFile, seen by lstat, and a write through it makes the target', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.symlink('later.txt', 'dangling')
    expect(await failure(async () => await fs.promises.stat('dangling'))).toMatchObject({ code: 'ENOENT', syscall: 'stat', path: 'dangling' })
    expect(await failure(async () => await fs.promises.readFile('dangling'))).toMatchObject({ code: 'ENOENT', syscall: 'open', path: 'dangling' })
    expect((await fs.promises.lstat('dangling')).isSymbolicLink()).toBe(true)
    await fs.promises.writeFile('dangling', 'now there')
    expect(await made.readRealFile('later.txt')).toBe('now there')
    expect(await made.readRealFile('dangling')).toBe('')
    expect((await fs.promises.lstat('dangling')).isSymbolicLink()).toBe(true)
    expect(await text(fs, 'dangling')).toBe('now there')
  })

  it('a cycle is ELOOP, naming the call and the path as the app passed it', async () => {
    const { fs } = await load()
    await fs.promises.symlink('b', 'a')
    await fs.promises.symlink('a', 'b')
    await fs.promises.symlink('self', 'self')
    for (const [path, call] of [['a', 'stat'], ['b/x', 'stat'], ['self', 'stat']] as const) {
      const error = await failure(async () => await fs.promises.stat(path))
      expect(error).toMatchObject({ code: 'ELOOP', errno: -40, syscall: call, path })
      expect(error.message).toBe(`ELOOP: too many symbolic links encountered, stat '${path}'`)
    }
    expect(await failure(async () => await fs.promises.readFile('a'))).toMatchObject({ code: 'ELOOP', syscall: 'open' })
    expect((await fs.promises.lstat('a')).isSymbolicLink()).toBe(true)
  })

  it('a chain of forty links is followed and one more is ELOOP', async () => {
    const { fs } = await load()
    await fs.promises.writeFile('end.txt', 'end')
    await fs.promises.symlink('end.txt', 'l0')
    for (let index = 1; index <= 41; index += 1) await fs.promises.symlink(`l${String(index - 1)}`, `l${String(index)}`)
    expect(await text(fs, 'l39')).toBe('end')
    expect(await failure(async () => await fs.promises.readFile('l40'))).toMatchObject({ code: 'ELOOP' })
  })

  it('a link whose target leaves the app\'s files is EACCES to every call that follows it, and nothing outside is reached', async () => {
    const { fs, calls } = await load('worker')
    await fs.promises.mkdir('d')
    await fs.promises.symlink('../../etc/passwd', 'up')
    await fs.promises.symlink('/etc/passwd', 'abs')
    await fs.promises.symlink('/orivon', 'above')
    await fs.promises.symlink('..', 'parent')
    await fs.promises.symlink('../../x', 'd/climb')
    await fs.promises.symlink(`${VIRTUAL_ROOT}/../other/secret`, 'around')
    calls.length = 0
    for (const link of ['up', 'abs', 'above', 'parent', 'd/climb', 'around']) {
      for (const through of [link, `${link}/x`]) {
        const asked = [
          await failure(async () => await fs.promises.readFile(through)),
          await failure(async () => await fs.promises.stat(through)),
          await failure(async () => await fs.promises.writeFile(through, 'x')),
          await failure(async () => await fs.promises.readdir(through)),
          await failure(async () => await fs.promises.mkdir(through)),
          await failure(async () => await fs.promises.access(through)),
          await failure(async () => await fs.promises.realpath(through)),
          await failure(async () => await fs.promises.open(through, 'r')),
          await failure(async () => { fs.statSync(through) }),
          await failure(async () => { fs.readFileSync(through) })
        ]
        for (const error of asked) expect(error, `${through}: ${error.message}`).toMatchObject({ code: 'EACCES', path: through })
        expect(fs.existsSync(through)).toBe(false)
      }
      // The link itself is still the app's own entry.
      expect((await fs.promises.lstat(link)).isSymbolicLink()).toBe(true)
    }
    // Only the links' own files were ever asked about, never a path outside the app's files.
    expect(calls.filter((call) => /etc|other|orivon\/|\.\./.test(call))).toEqual([])
  })

  it('a link into a picked path is made, and is refused when followed: the pick answers through its own handle', async () => {
    const { fs } = await load()
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const pick = registerPickedDirectory(createFakeDirectoryHandle().handle)
    await fs.promises.symlink(`${pick}/inside.txt`, 'topick')
    expect(await fs.promises.readlink('topick')).toBe(`${pick}/inside.txt`)
    const error = await failure(async () => await fs.promises.readFile('topick'))
    expect(error).toMatchObject({ code: 'EACCES', path: 'topick' })
    expect(error.message).toMatch(/leads to a picked path/)
  })
})

describe('making a link', () => {
  it('stores the target as written, a Buffer or a file: URL as its text', async () => {
    const { fs } = await load()
    await fs.promises.symlink('./a//b/../c', 'one')
    await fs.promises.symlink(bytes('from-buffer') as unknown as string, 'two')
    await fs.promises.symlink(new URL(`file://${VIRTUAL_ROOT}/from-url`) as unknown as string, 'three')
    expect(await fs.promises.readlink('one')).toBe('./a//b/../c')
    expect(await fs.promises.readlink('two')).toBe('from-buffer')
    expect(await fs.promises.readlink('three')).toBe(`${VIRTUAL_ROOT}/from-url`)
  })

  it('is EEXIST for a path that exists, a link included, and ENOENT for a folder that does not, in Node\'s words', async () => {
    const { fs } = await load()
    await fs.promises.writeFile('file', 'x')
    await fs.promises.mkdir('folder')
    await fs.promises.symlink('t', 'link')
    for (const path of ['file', 'folder', 'link', '.', VIRTUAL_ROOT, '/', '/orivon']) {
      const error = await failure(async () => await fs.promises.symlink('t', path))
      expect(error, path).toMatchObject({ code: 'EEXIST', errno: -17, syscall: 'symlink', path: 't', dest: path })
    }
    const missing = await failure(async () => await fs.promises.symlink('t', 'nowhere/link'))
    expect(missing).toMatchObject({ code: 'ENOENT', errno: -2, syscall: 'symlink', path: 't', dest: 'nowhere/link' })
    expect(missing.message).toBe("ENOENT: no such file or directory, symlink 't' -> 'nowhere/link'")
    expect(await failure(async () => await fs.promises.symlink('t', 'file/link'))).toMatchObject({ code: 'ENOTDIR' })
    expect(await failure(async () => await fs.promises.symlink('', 'empty'))).toMatchObject({ code: 'ENOENT' })
    expect(await failure(async () => await fs.promises.symlink('t', '../outside'))).toMatchObject({ code: 'EACCES', syscall: 'symlink' })
    expect(await failure(async () => await fs.promises.lstat('empty'))).toMatchObject({ code: 'ENOENT' })
  })

  it('is EPERM under the picked-path namespace', async () => {
    const { fs } = await load('worker')
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const pick = registerPickedDirectory(createFakeDirectoryHandle().handle)
    for (const path of [`${pick}/link`, pick, '/orivon/picked/stale/link', '/orivon/picked']) {
      expect(await failure(async () => await fs.promises.symlink('t', path)), path).toMatchObject({ code: 'EPERM', errno: -1, syscall: 'symlink', path: 't', dest: path })
      expect(await failure(async () => { fs.symlinkSync('t', path) }), path).toMatchObject({ code: 'EPERM', syscall: 'symlink' })
    }
  })

  it('works with and without a callback form, and a link made through one is the other\'s', async () => {
    const { fs } = await load()
    await new Promise<void>((resolve, reject) => { fs.symlink('target', 'cb', (error) => { if (error !== null) reject(error); else resolve() }) })
    await new Promise<void>((resolve, reject) => { fs.symlink('target', 'cb-typed', 'dir', (error) => { if (error !== null) reject(error); else resolve() }) })
    expect(await fs.promises.readlink('cb')).toBe('target')
    expect(await fs.promises.readlink('cb-typed')).toBe('target')
    const error = await new Promise<Error | null>((resolve) => { fs.symlink('target', 'cb', (failed) => { resolve(failed) }) })
    expect(error).toMatchObject({ code: 'EEXIST' })
    expect(() => (fs.symlink as unknown as (...args: unknown[]) => void)('t', 'x')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })

  it('does not make a hard link: link and linkSync still refuse by name', async () => {
    const { fs } = await load()
    expect(() => (fs.link as unknown as (...args: unknown[]) => void)('a', 'b')).toThrow(/link/)
    expect(() => (fs.linkSync as unknown as (...args: unknown[]) => void)('a', 'b')).toThrow(/linkSync/)
  })
})

describe('readlink', () => {
  it('answers a link\'s target, in the encoding asked, and EINVAL for anything else', async () => {
    const { fs } = await load()
    await fs.promises.writeFile('file', 'x')
    await fs.promises.mkdir('folder')
    await fs.promises.symlink('té', 'link')
    expect(await fs.promises.readlink('link')).toBe('té')
    expect(await fs.promises.readlink('link', 'utf8')).toBe('té')
    expect(await fs.promises.readlink('link', { encoding: 'hex' })).toBe('74c3a9')
    const buffer = await fs.promises.readlink('link', { encoding: 'buffer' })
    expect(buffer).toBeInstanceOf(Uint8Array)
    expect(new TextDecoder().decode(buffer as Uint8Array)).toBe('té')
    expect(await failure(async () => await fs.promises.readlink('link', 'nonsense'))).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    for (const path of ['file', 'folder', '.', VIRTUAL_ROOT, '/', '/orivon']) {
      expect(await failure(async () => await fs.promises.readlink(path)), path).toMatchObject({ code: 'EINVAL', errno: -22, syscall: 'readlink', path })
    }
    expect(await failure(async () => await fs.promises.readlink('missing'))).toMatchObject({ code: 'ENOENT', syscall: 'readlink', path: 'missing' })
    expect(await failure(async () => await fs.promises.readlink('/etc/passwd'))).toMatchObject({ code: 'EACCES' })
  })

  it('does not follow the last component, and does follow the ones before it', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('real')
    await fs.promises.symlink('real', 'folder')
    await fs.promises.symlink('a', 'real/inner')
    expect(await fs.promises.readlink('folder/inner')).toBe('a')
    expect(await failure(async () => await fs.promises.readlink('folder/missing'))).toMatchObject({ code: 'ENOENT' })
    expect(await fs.promises.readlink('folder')).toBe('real')
  })

  it('the callback form answers the target', async () => {
    const { fs } = await load()
    await fs.promises.symlink('there', 'l')
    const answer = await new Promise<unknown>((resolve, reject) => { fs.readlink('l', 'buffer', (error, target) => { if (error !== null) reject(error); else resolve(target) }) })
    expect(answer).toBeInstanceOf(Uint8Array)
    const plain = await new Promise<unknown>((resolve, reject) => { fs.readlink('l', (error, target) => { if (error !== null) reject(error); else resolve(target) }) })
    expect(plain).toBe('there')
  })
})

describe('removing, renaming and replacing', () => {
  it('unlink and rm remove the link, never the target', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.writeFile('target.txt', 'kept')
    await fs.promises.mkdir('folder')
    await fs.promises.writeFile('folder/in.txt', 'kept too')
    await fs.promises.symlink('target.txt', 'l1')
    await fs.promises.symlink('target.txt', 'l2')
    await fs.promises.symlink('folder', 'l3')
    await fs.promises.unlink('l1')
    await fs.promises.rm('l2')
    await fs.promises.rm('l3', { recursive: true })
    expect(await made.readRealFile('target.txt')).toBe('kept')
    expect(await made.readRealFile('folder/in.txt')).toBe('kept too')
    expect(await tableOnDisk(made)).toEqual({})
    // The names are free again.
    await fs.promises.writeFile('l1', 'a plain file now')
    expect((await fs.promises.lstat('l1')).isSymbolicLink()).toBe(false)
  })

  it('rmdir of a link is ENOTDIR, as Node\'s, and leaves it', async () => {
    const { fs } = await load()
    await fs.promises.mkdir('folder')
    await fs.promises.symlink('folder', 'l')
    expect(await failure(async () => await fs.promises.rmdir('l'))).toMatchObject({ code: 'ENOTDIR' })
    expect((await fs.promises.lstat('l')).isSymbolicLink()).toBe(true)
  })

  it('rename moves a link, replaces one at the destination, and moves a folder\'s links with it', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.writeFile('target.txt', 'x')
    await fs.promises.writeFile('other.txt', 'y')
    await fs.promises.symlink('target.txt', 'l')
    await fs.promises.symlink('other.txt', 'taken')
    await fs.promises.rename('l', 'moved')
    expect(await fs.promises.readlink('moved')).toBe('target.txt')
    expect(await failure(async () => await fs.promises.lstat('l'))).toMatchObject({ code: 'ENOENT' })
    await fs.promises.rename('moved', 'taken')
    expect(await fs.promises.readlink('taken')).toBe('target.txt')
    expect(await tableOnDisk(made)).toEqual({ taken: 'target.txt' })

    await fs.promises.mkdir('dir/sub', { recursive: true })
    await fs.promises.writeFile('dir/f.txt', 'in dir')
    await fs.promises.symlink('f.txt', 'dir/link')
    await fs.promises.symlink('../f.txt', 'dir/sub/deeper')
    await fs.promises.rename('dir', 'renamed')
    expect(await text(fs, 'renamed/link')).toBe('in dir')
    expect(await text(fs, 'renamed/sub/deeper')).toBe('in dir')
    expect(await tableOnDisk(made)).toEqual({ taken: 'target.txt', 'renamed/link': 'f.txt', 'renamed/sub/deeper': '../f.txt' })
  })

  it('a file renamed over a link replaces it', async () => {
    const { fs } = await load()
    await fs.promises.symlink('t', 'l')
    await fs.promises.writeFile('plain', '')
    await fs.promises.rename('plain', 'l')
    expect((await fs.promises.lstat('l')).isSymbolicLink()).toBe(false)
    expect(await failure(async () => await fs.promises.readlink('l'))).toMatchObject({ code: 'EINVAL' })
  })

  it('rm -r of a folder drops the links under it, and keeps the others', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.mkdir('dir/sub', { recursive: true })
    await fs.promises.writeFile('keep.txt', 'k')
    await fs.promises.symlink('x', 'dir/a')
    await fs.promises.symlink('y', 'dir/sub/b')
    await fs.promises.symlink('keep.txt', 'outside')
    await fs.promises.rm('dir', { recursive: true })
    expect(await tableOnDisk(made)).toEqual({ outside: 'keep.txt' })
    await fs.promises.mkdir('dir')
    expect(await failure(async () => await fs.promises.readlink('dir/a'))).toMatchObject({ code: 'ENOENT' })
    await fs.promises.mkdir('gone')
    await fs.promises.symlink('z', 'gone/c')
    await fs.promises.rmdir('gone', { recursive: true })
    expect(await tableOnDisk(made)).toEqual({ outside: 'keep.txt' })
  })

  it('a table entry whose file was made non-empty or removed outside the shim is not a link', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.symlink('t', 'filled')
    await fs.promises.symlink('t', 'gone')
    await made.orivon.fs.writeFile('filled', bytes('real content'))
    await made.orivon.fs.rm('gone')
    expect((await fs.promises.lstat('filled')).isSymbolicLink()).toBe(false)
    expect(await text(fs, 'filled')).toBe('real content')
    expect(await failure(async () => await fs.promises.readlink('filled'))).toMatchObject({ code: 'EINVAL' })
    expect(await failure(async () => await fs.promises.lstat('gone'))).toMatchObject({ code: 'ENOENT' })
    expect(await failure(async () => await fs.promises.readlink('gone'))).toMatchObject({ code: 'ENOENT' })
    // Both are dropped with the next write of the table.
    await fs.promises.symlink('u', 'fresh')
    expect(await tableOnDisk(made)).toEqual({ fresh: 'u' })
  })
})

describe('realms', () => {
  it('a fresh realm sees the links the table holds', async () => {
    const { fs, disk: made } = await load()
    await fs.promises.writeFile('target.txt', 'shared')
    await fs.promises.symlink('target.txt', 'l')
    expect(await tableOnDisk(made)).toEqual({ l: 'target.txt' })
    const second = await anotherRealm()
    expect(second).not.toBe(fs)
    expect((await second.promises.lstat('l')).isSymbolicLink()).toBe(true)
    expect(await text(second, 'l')).toBe('shared')
    expect(second.readlinkSync).toBeDefined()
  })

  it('a link made after a realm cached the table is seen once a stat meets its empty file', async () => {
    const { fs, calls } = await load()
    await fs.promises.writeFile('target.txt', 'late')
    await fs.promises.stat('target.txt')
    const second = await anotherRealm()
    await second.promises.symlink('target.txt', 'made-elsewhere')
    calls.length = 0
    expect((await fs.promises.lstat('made-elsewhere')).isSymbolicLink()).toBe(true)
    expect(calls).toContain(`readFile ${LINK_TABLE}`)
    expect(await text(fs, 'made-elsewhere')).toBe('late')
    expect((await fs.promises.stat('made-elsewhere')).size).toBe(4)
  })

  it('stat follows a link another realm made, once it meets the empty file', async () => {
    const { fs } = await load()
    await fs.promises.writeFile('target.txt', 'late')
    await fs.promises.stat('target.txt')
    const second = await anotherRealm()
    await second.promises.symlink('target.txt', 'made-elsewhere')
    expect((await fs.promises.stat('made-elsewhere')).size).toBe(4)
  })

  it('an empty file that is not a link asks for the table once, not each time', async () => {
    const { fs, calls } = await load()
    await fs.promises.writeFile('empty', '')
    await fs.promises.stat('empty')
    calls.length = 0
    await fs.promises.stat('empty')
    await fs.promises.lstat('empty')
    expect(calls).toEqual(['stat empty', 'stat empty'])
  })

  it('links made by two realms, one after the other, are all kept: a write goes onto what the file holds', async () => {
    const { fs, disk: made } = await load()
    const second = await anotherRealm()
    await fs.promises.symlink('one', 'a')
    await second.promises.symlink('two', 'b')
    await fs.promises.symlink('three', 'c')
    expect(await tableOnDisk(made)).toEqual({ a: 'one', b: 'two', c: 'three' })
  })

  it('links made by two realms at the same moment are all kept', async () => {
    const { fs, disk: made } = await load()
    const second = await anotherRealm()
    await Promise.all([
      fs.promises.symlink('one', 'a'), second.promises.symlink('two', 'b'),
      fs.promises.symlink('three', 'c'), second.promises.symlink('four', 'd')
    ])
    expect(await tableOnDisk(made)).toEqual({ a: 'one', b: 'two', c: 'three', d: 'four' })
  })

  it('a read that cannot be answered stops the call and says where the words came from, never reading as no links', async () => {
    const { fs } = await load()
    const denied = Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
    const real = (globalThis as GlobalWithOrivon).orivon as Orivon
    ;(globalThis as GlobalWithOrivon).orivon = { ...real, fs: { ...real.fs, readFile: async () => { throw denied } } } as unknown as Orivon
    const error = await failure(async () => await fs.promises.readFile('a.txt'))
    expect(error.message).toMatch(/symbolic links/)
  })
})

describe('with no link, nothing more is asked of the broker', () => {
  it('the table is read once, at the first path call, and every call after makes the calls it always did', async () => {
    const { fs, calls } = await load()
    await fs.promises.mkdir('d')
    expect(calls).toEqual([`readFile ${LINK_TABLE}`, 'mkdir d'])
    calls.length = 0
    await fs.promises.writeFile('d/a.txt', 'x')
    await fs.promises.readFile('d/a.txt')
    await fs.promises.stat('d/a.txt')
    await fs.promises.lstat('d/a.txt')
    await fs.promises.readdir('d')
    await fs.promises.rename('d/a.txt', 'd/b.txt')
    await fs.promises.unlink('d/b.txt')
    await fs.promises.rm('d', { recursive: true })
    await fs.promises.access('.')
    await fs.promises.stat('.')
    expect(calls).toEqual([
      'writeFile d/a.txt', 'readFile d/a.txt', 'stat d/a.txt', 'stat d/a.txt', 'readdir d', 'rename d/a.txt', 'rm d/b.txt', 'rm d'
    ])
  })

  it('a path outside the app\'s files and the root itself are answered without reading the table', async () => {
    const { fs, calls } = await load()
    await fs.promises.stat('.')
    await fs.promises.stat(VIRTUAL_ROOT)
    await fs.promises.access('/orivon')
    await failure(async () => await fs.promises.readFile('/etc/passwd'))
    await failure(async () => await fs.promises.readFile('../x'))
    await failure(async () => await fs.promises.rename('a', '../b'))
    expect(calls).toEqual([])
  })
})

describe('the synchronous family', () => {
  it.each(['worker', 'page'] as const)('works as the asynchronous one does, on %s', async (channel) => {
    const { fs, disk: made } = await load(channel)
    fs.mkdirSync('real/inner', { recursive: true })
    fs.writeFileSync('real/inner/f.txt', 'sync')
    fs.symlinkSync('real/inner/f.txt', 'file-link')
    fs.symlinkSync('real', 'folder-link')
    fs.symlinkSync('missing', 'dangling')
    expect(() => { fs.symlinkSync('t', 'file-link') }).toThrow(expect.objectContaining({ code: 'EEXIST', dest: 'file-link' }) as Error)
    expect(() => { fs.symlinkSync('t', 'no/folder') }).toThrow(expect.objectContaining({ code: 'ENOENT' }) as Error)

    const link = fs.lstatSync('file-link')
    expect(link?.isSymbolicLink()).toBe(true)
    expect(link?.size).toBe('real/inner/f.txt'.length)
    expect(fs.statSync('file-link')?.isFile()).toBe(true)
    expect(fs.statSync('folder-link')?.isDirectory()).toBe(true)
    expect(fs.readlinkSync('file-link')).toBe('real/inner/f.txt')
    expect(fs.readlinkSync('file-link', 'buffer')).toBeInstanceOf(Uint8Array)
    expect(() => fs.readlinkSync('real')).toThrow(expect.objectContaining({ code: 'EINVAL' }) as Error)
    expect(() => fs.readlinkSync('nothing')).toThrow(expect.objectContaining({ code: 'ENOENT' }) as Error)
    expect(fs.readFileSync('file-link', 'utf8')).toBe('sync')
    expect(fs.readFileSync('folder-link/inner/f.txt', 'utf8')).toBe('sync')
    expect(fs.existsSync('dangling')).toBe(false)
    expect(fs.existsSync('folder-link/inner')).toBe(true)
    expect(fs.statSync('dangling', { throwIfNoEntry: false })).toBeUndefined()
    expect(fs.lstatSync('dangling')?.isSymbolicLink()).toBe(true)
    expect(fs.realpathSync('folder-link/inner')).toBe(`${VIRTUAL_ROOT}/real/inner`)

    if (channel === 'worker') {
      const names = listed(fs, 'real').map((entry) => entry.name)
      expect(names).toEqual(['inner'])
      fs.writeFileSync('folder-link/inner/g.txt', 'through')
      expect(await made.readRealFile('real/inner/g.txt')).toBe('through')
    }
    const kinds = Object.fromEntries(listed(fs, 'real/inner').map((entry) => [entry.name, entry.isSymbolicLink()]))
    expect(kinds['f.txt']).toBe(false)
    const dir = fs.opendirSync('real')
    expect(dir.readSync()?.isSymbolicLink()).toBe(false)
    dir.closeSync()

    fs.renameSync('file-link', 'renamed-link')
    expect(fs.readlinkSync('renamed-link')).toBe('real/inner/f.txt')
    fs.unlinkSync('renamed-link')
    fs.rmSync('dangling')
    expect(fs.readFileSync('real/inner/f.txt', 'utf8')).toBe('sync')
    expect(await tableOnDisk(made)).toEqual({ 'folder-link': 'real' })
    fs.rmSync('folder-link')
    expect(await tableOnDisk(made)).toEqual({})
  })

  it('a link made through one family is the other\'s, and the readers of a realm share one table', async () => {
    const { fs } = await load('worker')
    await fs.promises.writeFile('t.txt', 'shared')
    await fs.promises.symlink('t.txt', 'async-made')
    fs.symlinkSync('t.txt', 'sync-made')
    expect(fs.readFileSync('async-made', 'utf8')).toBe('shared')
    expect(await text(fs, 'sync-made')).toBe('shared')
    fs.unlinkSync('async-made')
    expect(await failure(async () => await fs.promises.readlink('async-made'))).toMatchObject({ code: 'ENOENT' })
  })

  it('a link made after a realm cached the table is seen by a synchronous stat that meets its empty file', async () => {
    const { fs } = await load('worker')
    fs.writeFileSync('t.txt', 'late')
    fs.statSync('t.txt')
    const second = await anotherRealm()
    second.symlinkSync('t.txt', 'elsewhere')
    expect(fs.lstatSync('elsewhere')?.isSymbolicLink()).toBe(true)
    expect(fs.statSync('elsewhere')?.size).toBe(4)
  })

  it('refuses where it always did without a channel, and a link target outside the files is EACCES in it too', async () => {
    const { fs } = await load('worker')
    fs.symlinkSync('../../etc/passwd', 'up')
    expect(() => fs.statSync('up')).toThrow(expect.objectContaining({ code: 'EACCES', path: 'up' }) as Error)
    expect(() => fs.readFileSync('up')).toThrow(expect.objectContaining({ code: 'EACCES', path: 'up' }) as Error)
    expect(fs.existsSync('up')).toBe(false)
  })
})
