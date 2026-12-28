// A descriptor held on a page across an awaited rename, on a site whose files have links: what is written after the
// rename is saved, as it is on a site with none.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

describe.each([['no link', false], ['a hard link', true]] as const)('a file held open on a page with %s', (_name, linked) => {
  it.each(['file', 'folder'] as const)('keeps what is written after its %s is renamed', async (what) => {
    const { fs } = await loadShim('page')
    fs.mkdirSync('d')
    fs.writeFileSync('other', 'x')
    if (linked) fs.linkSync('other', 'second')
    const fd = fs.openSync('d/log', 'a')
    fs.writeSync(fd, 'one ')
    if (what === 'file') await fs.promises.rename('d/log', 'd/old')
    else await fs.promises.rename('d', 'e')
    fs.writeSync(fd, 'two')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    expect(fs.readFileSync(what === 'file' ? 'd/old' : 'e/log', 'utf8')).toBe('one two')
  })
})
