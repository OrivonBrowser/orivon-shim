// A relative path is read from the working directory `process.chdir` set, and a path that climbs out of the app's files
// from there is refused as one written absolute is: `chdir('sub')` then `readFileSync('../../x')` is EACCES, never a
// read of a file outside the root. With the directory at the root (where a page starts) or outside it (a `process` that is
// not the shim's, as under Node's own test runner) a relative path means what it said before `chdir` existed.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { loadShim, rejectionOf, thrownBy, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.restoreAllMocks()
  await unloadShim()
})

/** Runs `run` (and what it returns, when that is a promise) with the page's `process.cwd()` answering `directory`, as it does after `process.chdir`. */
function inDirectory<T> (directory: string, run: () => T): T {
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(directory)
  let restore = true
  try {
    const result = run()
    if (result instanceof Promise) {
      restore = false
      return result.finally(() => { cwd.mockRestore() }) as T
    }
    return result
  } finally {
    if (restore) cwd.mockRestore()
  }
}

async function shimWithFiles (): Promise<Awaited<ReturnType<typeof loadShim>>> {
  const shim = await loadShim('worker')
  mkdirSync(join(shim.disk.root, 'sub', 'deeper'), { recursive: true })
  writeFileSync(join(shim.disk.root, 'top.txt'), 'top')
  writeFileSync(join(shim.disk.root, 'sub', 'inner.txt'), 'inner')
  writeFileSync(join(shim.disk.root, 'sub', 'deeper', 'bottom.txt'), 'bottom')
  return shim
}

describe('a relative path after chdir', () => {
  it('is read from the directory chdir set, and `..` climbs within the root', async () => {
    const { fs } = await shimWithFiles()
    inDirectory(`${VIRTUAL_ROOT}/sub`, () => {
      expect(fs.readFileSync('inner.txt', 'utf8')).toBe('inner')
      expect(fs.readFileSync('./deeper/bottom.txt', 'utf8')).toBe('bottom')
      expect(fs.readFileSync('../top.txt', 'utf8')).toBe('top')
      expect(fs.existsSync('inner.txt')).toBe(true)
      expect(fs.existsSync('top.txt')).toBe(false)
      expect((fs.readdirSync('.') as string[]).sort()).toEqual(['deeper', 'inner.txt'])
      expect(fs.statSync('deeper')?.isDirectory()).toBe(true)
      // An absolute path ignores the directory.
      expect(fs.readFileSync(`${VIRTUAL_ROOT}/top.txt`, 'utf8')).toBe('top')
    })
    await inDirectory(`${VIRTUAL_ROOT}/sub/deeper`, async () => {
      expect(await fs.promises.readFile('bottom.txt', 'utf8')).toBe('bottom')
      expect(await fs.promises.readFile('../../top.txt', 'utf8')).toBe('top')
    })
  })

  it('cannot leave the root with `..`: EACCES for the synchronous calls, the promises and the callbacks alike', async () => {
    const { fs } = await shimWithFiles()
    inDirectory(`${VIRTUAL_ROOT}/sub`, () => {
      for (const climbing of ['../../x', '../..', '../../etc/passwd', 'deeper/../../../x']) {
        const refused = thrownBy(() => fs.readFileSync(climbing))
        expect([climbing, refused?.code, refused?.syscall]).toEqual([climbing, 'EACCES', 'open'])
        expect(thrownBy(() => fs.statSync(climbing))?.code, climbing).toBe('EACCES')
        expect(thrownBy(() => fs.readdirSync(climbing))?.code, climbing).toBe('EACCES')
        expect(thrownBy(() => fs.writeFileSync(climbing, 'x'))?.code, climbing).toBe('EACCES')
        expect(thrownBy(() => fs.mkdirSync(climbing))?.code, climbing).toBe('EACCES')
        // existsSync answers false for what it may not see, as it does for a missing file.
        expect(fs.existsSync(climbing), climbing).toBe(false)
      }
    })
    await inDirectory(`${VIRTUAL_ROOT}/sub`, async () => {
      expect((await rejectionOf(async () => await fs.promises.readFile('../../x')))?.code).toBe('EACCES')
      expect((await rejectionOf(async () => await fs.promises.stat('../..')))?.code).toBe('EACCES')
    })
    // Nothing was written outside the root, nor inside it by a refused path.
    expect(fs.existsSync(`${VIRTUAL_ROOT}/x`)).toBe(false)
  })

  it('is refused from a directory that is itself outside the root as a relative path was before chdir existed: read from the root', async () => {
    const { fs } = await shimWithFiles()
    inDirectory('/home/someone/project', () => {
      expect(fs.readFileSync('top.txt', 'utf8')).toBe('top')
      expect(thrownBy(() => fs.readFileSync('../x'))?.code).toBe('EACCES')
    })
  })

  it('at the root keeps what a relative path meant: from the root, and `..` is outside', async () => {
    const { fs } = await shimWithFiles()
    inDirectory(VIRTUAL_ROOT, () => {
      expect(fs.readFileSync('top.txt', 'utf8')).toBe('top')
      expect(fs.readFileSync('sub/inner.txt', 'utf8')).toBe('inner')
      expect(thrownBy(() => fs.readFileSync('../x'))?.code).toBe('EACCES')
      expect(thrownBy(() => fs.readFileSync('sub/../../x'))?.code).toBe('EACCES')
    })
  })
})
