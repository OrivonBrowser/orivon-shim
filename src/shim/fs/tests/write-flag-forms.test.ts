// The flags `writeFile` and `appendFile` take when the option is there and empty, and the spellings the browser does not.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

describe('an empty or null flag', () => {
  it.each([null, ''])('is w for writeFile and writeFileSync, a for appendFileSync (%j)', async (flag) => {
    const { fs } = await loadShim('worker')
    const options = { flag } as never
    await fs.promises.writeFile('a', 'long text', options)
    await fs.promises.writeFile('a', 'one', options)
    expect(fs.readFileSync('a', 'utf8')).toBe('one')
    fs.writeFileSync('a', 'two', options)
    fs.appendFileSync('a', '!', options)
    expect(fs.readFileSync('a', 'utf8')).toBe('two!')
    fs.writeFileSync('b', 'new', { flag, flush: true } as never)
    expect(fs.readFileSync('b', 'utf8')).toBe('new')
  })
})

describe('an append flag written with s', () => {
  it('opens and appends', async () => {
    const { fs } = await loadShim()
    await fs.promises.writeFile('log', 'a')
    for (const flag of ['as', 'sa', 'as+']) await fs.promises.appendFile('log', 'b', { flag })
    expect(await fs.promises.readFile('log', 'utf8')).toBe('abbb')
  })
})
