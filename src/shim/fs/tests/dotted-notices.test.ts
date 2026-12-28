// A file written by a relative path with `..` in it is heard and listed like any other.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

describe('a write through `..`', () => {
  it('is heard by a watcher of the root and listed there, from either family', async () => {
    const { fs } = await loadShim('worker')
    fs.mkdirSync('sub')
    const heard = new Set<string>()
    const watcher = fs.watch('.', (_event, name) => { heard.add(String(name)) })
    fs.writeFileSync('sub/../w1', 'x')
    await fs.promises.writeFile('sub/../w2', 'x')
    await vi.waitFor(() => { expect([...heard]).toEqual(expect.arrayContaining(['w1', 'w2'])) })
    watcher.close()
    expect(fs.readdirSync('.')).toEqual(expect.arrayContaining(['w1', 'w2']))
  })
})
