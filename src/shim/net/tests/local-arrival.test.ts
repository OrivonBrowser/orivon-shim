// A connection between two parts of the app (local/bus.ts) is how one learns what the other did to the files: whoever remembers them
// (fs/outside.ts) hears that something came before it can be read.

import { describe, expect, it } from 'vitest'
import { onArrival } from '../../fs/outside.js'
import { connectTo, type LocalConnection, register } from '../local/bus.js'

describe('what comes over a connection inside the app', () => {
  it('is told before it is read, and so is who connects', async () => {
    let arrivals = 0
    onArrival(() => { arrivals++ })
    const served = await register('unix:/arrival')
    const taken = served?.connections.getReader().read()
    const mine = await connectTo('unix:/arrival', new AbortController().signal) as LocalConnection
    const theirs = (await taken)?.value as LocalConnection
    expect(arrivals).toBeGreaterThan(0)
    const before = arrivals
    const writer = mine.writable.getWriter()
    void writer.write(new TextEncoder().encode('it is done'))
    const { value } = await theirs.readable.getReader().read()
    expect(new TextDecoder().decode(value)).toBe('it is done')
    expect(arrivals).toBeGreaterThan(before)
    await mine.close()
    await served?.close()
  })
})
