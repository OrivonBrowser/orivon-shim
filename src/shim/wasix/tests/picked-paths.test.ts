// What the person picked has its paths beside the app's own files: whoever serves a program its files is asked for them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Errno } from '../../wasi/errno.js'
import type { Call } from '../kernel/types.js'
import { makeSymlink } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let root = ''
let fs: Awaited<ReturnType<typeof createRealDiskFs>>['orivon']['fs']
const call = undefined as unknown as Call

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'picked-paths-'))
  mkdirSync(join(root, 'orivon', 'picked', 'id', 'inner'), { recursive: true })
  writeFileSync(join(root, 'orivon', 'picked', 'id', 'inner', 'deep.txt'), 'deep')
  fs = (await createRealDiskFs(root)).orivon.fs
})
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

async function read (path: string): Promise<string> {
  const file = await openPath(new Vfs(fs), call, { base: '/', path, follow: true, oflags: 0, rights: 2n, fdflags: 0 })
  try { return Buffer.from(await file.read(call, 100)).toString() } finally { await file.release() }
}

describe('a path of what the person picked', () => {
  it('reaches the files the program is served', async () => {
    expect((await new Vfs(fs).stat('/', '/orivon/picked/id/inner/deep.txt', true, undefined)).size).toBe(4n)
    expect(await read('/orivon/picked/id/inner/deep.txt')).toBe('deep')
  })

  it('finds nothing where nothing was picked, and nothing else beside the app\'s files', async () => {
    await expect(read('/orivon/picked/none/deep.txt')).rejects.toMatchObject({ errno: Errno.NOENT })
    await expect(read('/orivon/other/deep.txt')).rejects.toMatchObject({ errno: Errno.NOENT })
  })
})

describe('a link kept in the app\'s files that leads to a picked path', () => {
  it('is not followed, while the link itself and the picked path are still there', async () => {
    const vfs = new Vfs(fs)
    mkdirSync(join(root, 'tree'), { recursive: true })
    await makeSymlink(vfs, undefined, '/orivon/picked/id', '/', 'tree/absolute')
    await makeSymlink(vfs, undefined, '../../picked', '/orivon/app', 'tree/relative')
    for (const path of ['tree/absolute/inner/deep.txt', '/orivon/app/tree/relative/id/inner/deep.txt', 'tree/absolute/', '/orivon/app/tree/relative']) {
      await expect(vfs.stat('/', path, true, undefined), path).rejects.toMatchObject({ errno: Errno.ACCES })
    }
    await expect(read('tree/absolute/inner/deep.txt')).rejects.toMatchObject({ errno: Errno.ACCES })
    expect((await vfs.stat('/', 'tree/absolute', false, undefined)).size).toBeGreaterThan(0n)
    expect(await read('/orivon/picked/id/inner/deep.txt')).toBe('deep')
    expect((await vfs.stat('/orivon/picked/id', 'inner/deep.txt', true, undefined)).size).toBe(4n)
  })
})
