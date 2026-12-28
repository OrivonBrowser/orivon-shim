// What `readdir` with file types says of a name another entry was renamed over: the kind of what is there now.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

const kindOf = (entry: { isFile: () => boolean, isSymbolicLink: () => boolean }): [boolean, boolean] => [entry.isFile(), entry.isSymbolicLink()]

describe('a link renamed over a file', () => {
  it('is listed as a link by readdirSync', async () => {
    const { fs } = await loadShim('worker')
    fs.mkdirSync('d')
    fs.writeFileSync('d/current', 'old')
    fs.writeFileSync('d/target', 'new')
    fs.readdirSync('d', { withFileTypes: true })
    fs.symlinkSync('target', 'd/next')
    fs.renameSync('d/next', 'd/current')
    const current = fs.readdirSync('d', { withFileTypes: true }).find((entry) => (entry as { name: string }).name === 'current')
    expect(kindOf(current as never)).toEqual([false, true])
  })

  it('is listed as a link after the asynchronous rename too, and a plain rename over a file stays a file', async () => {
    const { fs } = await loadShim()
    await fs.promises.mkdir('d')
    for (const name of ['d/current', 'd/target', 'd/kept', 'd/other']) await fs.promises.writeFile(name, 'x')
    await fs.promises.readdir('d', { withFileTypes: true })
    await fs.promises.symlink('target', 'd/next')
    await fs.promises.rename('d/next', 'd/current')
    await fs.promises.rename('d/other', 'd/kept')
    const entries = await fs.promises.readdir('d', { withFileTypes: true })
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, kindOf(entry)]))
    expect(byName['current']).toEqual([false, true])
    expect(byName['kept']).toEqual([true, false])
  })
})
