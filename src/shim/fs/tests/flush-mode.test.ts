// `writeFileSync` with `flush` keeps the mode it was given, as without it.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

afterEach(unloadShim)

describe('a new file written with a mode and flush in a thread', () => {
  it('has that mode', async () => {
    const { fs } = await loadShim('worker')
    fs.writeFileSync('key', 'secret', { mode: 0o600, flush: true })
    fs.appendFileSync('log', 'x', { mode: 0o600, flush: true })
    expect(['key', 'log'].map((name) => (fs.statSync(name)?.mode as number) & 0o777)).toEqual([0o600, 0o600])
  })
})
