// One file named several ways is one file: one inode, one set of bytes under it, and copying it onto itself leaves it.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

const NAMES = ['x', './x', 'd/../x', './d/.././x', '/orivon/app/x']

describe('a file named more than one way', () => {
  it('has one inode', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.mkdir('d')
    await fs.promises.writeFile('x', 'content')
    const inodes = await Promise.all(NAMES.map(async (name) => (await fs.promises.stat(name)).ino))
    expect(new Set(inodes).size).toBe(1)
    expect(new Set(NAMES.map((name) => fs.statSync(name)?.ino))).toEqual(new Set(inodes))
  })

  it.each([
    ['copyFile', async (fs: typeof import('../fs.js')) => { await fs.promises.copyFile('./x', 'x') }],
    ['copyFileSync', async (fs: typeof import('../fs.js')) => { fs.copyFileSync('./x', 'x') }],
    ['cp', async (fs: typeof import('../fs.js')) => { await fs.promises.cp('./x', 'x').catch((error: unknown) => { expect((error as { code: string }).code).toBe('ERR_FS_CP_EINVAL') }) }],
    ['cpSync', async (fs: typeof import('../fs.js')) => { expect(() => fs.cpSync('./x', 'x')).toThrow() }]
  ])('keeps its bytes when %s copies it onto itself', async (_name, copy) => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('x', 'content')
    await copy(fs)
    expect(await fs.promises.readFile('x', 'utf8')).toBe('content')
  })

  it.each(['worker', 'page'] as const)('takes the appends of two descriptors named differently, on the %s', async (twin) => {
    const { fs } = await loadShim(twin)
    const [one, two] = [await fs.promises.open('./n.log', 'a'), await fs.promises.open('n.log', 'a')]
    await one.write('first,')
    await two.write('second,')
    await one.write('third,')
    await one.close()
    await two.close()
    expect(await fs.promises.readFile('n.log', 'utf8')).toBe('first,second,third,')
  })

  it('still says no to a file named as a folder', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('x', 'content')
    await expect(fs.promises.readFile('./x/')).rejects.toThrow()
  })
})

// The browser drops a slash at the end of a path before it opens anything, on every system: the refusal is the shim's.
describe('a file named as a folder', () => {
  type Fs = typeof import('../fs.js')
  type Call = (fs: Fs, path: string) => unknown
  const CALLS: Array<[string, Call, Call]> = [
    ['readFile', async (fs, path) => await fs.promises.readFile(path), (fs, path) => fs.readFileSync(path)],
    ['stat', async (fs, path) => await fs.promises.stat(path), (fs, path) => fs.statSync(path)],
    ['lstat', async (fs, path) => await fs.promises.lstat(path), (fs, path) => fs.lstatSync(path)],
    ['access', async (fs, path) => { await fs.promises.access(path) }, (fs, path) => { fs.accessSync(path) }],
    ['open', async (fs, path) => await fs.promises.open(path, 'r'), (fs, path) => fs.openSync(path, 'r')],
    ['readdir', async (fs, path) => await fs.promises.readdir(path), (fs, path) => fs.readdirSync(path)],
    ['truncate', async (fs, path) => { await fs.promises.truncate(path) }, (fs, path) => { fs.truncateSync(path) }],
    ['unlink', async (fs, path) => { await fs.promises.unlink(path) }, (fs, path) => { fs.unlinkSync(path) }],
    ['rm', async (fs, path) => { await fs.promises.rm(path) }, (fs, path) => { fs.rmSync(path) }],
    ['rename from it', async (fs, path) => { await fs.promises.rename(path, 'y') }, (fs, path) => { fs.renameSync(path, 'y') }],
    ['rename onto it', async (fs, path) => { await fs.promises.rename('z', path) }, (fs, path) => { fs.renameSync('z', path) }],
    ['copyFile from it', async (fs, path) => { await fs.promises.copyFile(path, 'y') }, (fs, path) => { fs.copyFileSync(path, 'y') }]
  ]
  const refused = { code: 'ENOTDIR' }

  it.each(CALLS)('is ENOTDIR for %s, and left as it is', async (_name, call, sync) => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('x', 'content')
    await fs.promises.writeFile('z', 'another')
    for (const path of ['x/', './x/', '/orivon/app/x/']) {
      await expect(call(fs, path), path).rejects.toMatchObject(refused)
      expect(() => sync(fs, path), path).toThrow(expect.objectContaining(refused))
    }
    expect((await fs.promises.readdir('.')).filter((name) => !name.startsWith('.')).sort()).toEqual(['x', 'z'])
    expect(await fs.promises.readFile('x', 'utf8')).toBe('content')
  })

  it('is not there for existsSync, and is EEXIST for a call that makes a name', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('x', 'content')
    await fs.promises.writeFile('z', 'another')
    for (const make of [async () => { await fs.promises.symlink('z', 'x/') }, async () => { fs.symlinkSync('z', 'x/') }, async () => { await fs.promises.link('z', 'x/') }]) {
      await expect(make()).rejects.toMatchObject({ code: 'EEXIST' })
    }
    expect([fs.existsSync('x'), fs.existsSync('x/')]).toEqual([true, false])
    await expect(fs.promises.mkdir('x/')).rejects.toMatchObject({ code: 'EEXIST' })
    expect(() => { fs.mkdirSync('x/') }).toThrow(expect.objectContaining({ code: 'EEXIST' }))
  })

  it('is written over by nothing that names it so', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.writeFile('x', 'content')
    await expect(fs.promises.writeFile('x/', 'lost')).rejects.toThrow()
    expect(() => { fs.writeFileSync('x/', 'lost') }).toThrow()
    expect(await fs.promises.readFile('x', 'utf8')).toBe('content')
  })

  it('a folder, and a link to one, answer as ever', async () => {
    const { fs } = await loadShim('worker')
    await fs.promises.mkdir('d/', { recursive: true })
    await fs.promises.writeFile('d/f', 'inside')
    await fs.promises.symlink('d', 'l')
    for (const path of ['d/', 'l/', '/orivon/app/d/']) {
      expect(await fs.promises.readdir(path), path).toEqual(['f'])
      expect([fs.readdirSync(path), fs.statSync(path)?.isDirectory(), fs.existsSync(path)], path).toEqual([['f'], true, true])
    }
    await fs.promises.rename('d/', 'e/')
    expect(await fs.promises.readdir('e/')).toEqual(['f'])
    await fs.promises.rm('e/', { recursive: true })
    expect(fs.existsSync('e/')).toBe(false)
  })
})
