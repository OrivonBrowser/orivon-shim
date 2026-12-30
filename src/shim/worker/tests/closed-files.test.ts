// A Worker that opens and closes files for as long as it lives leaves nothing of them in the page or in itself.

import { afterEach, describe, expect, it } from 'vitest'
import { createOrivonClient } from '../orivon-client.js'
import { serveOrivon } from '../orivon-server.js'

const ports: MessagePort[] = []
afterEach(() => { for (const port of ports.splice(0)) port.close() })

interface File { read: () => Promise<number>, close: () => Promise<void>, closed: Promise<void> }

function linked (open: () => object): { open: () => Promise<File>, dispose: () => Promise<void> } {
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  const server = serveOrivon(port1, { fs: { open: async () => open() } })
  const client = createOrivonClient(port2) as unknown as { fs: { open: (path: string) => Promise<File> } }
  return { open: async () => await client.fs.open('/f'), dispose: async () => { await server.dispose() } }
}

describe('a file of a Worker', () => {
  it('is let go of by the page once it is closed', async () => {
    let closes = 0
    const { open, dispose } = linked(() => {
      const file = { id: 'f', read: async () => 1, truncate: async () => {}, close: async () => { closes++ } }
      return file
    })
    for (let at = 0; at < 20; at++) {
      const file = await open()
      expect(await file.read()).toBe(1)
      await file.close()
      // The page's file has none; the Worker's says so all the same.
      await file.closed
      await expect(file.read()).rejects.toThrow('handle is closed')
      // A second close does nothing.
      await file.close()
    }
    expect(closes).toBe(20)
    await dispose()
    // Those that are closed are not closed again.
    expect(closes).toBe(20)
  })

  it('stays where its close failed', async () => {
    let closes = 0
    const { open, dispose } = linked(() => ({ id: 'f', read: async () => 1, truncate: async () => {}, close: async () => { if (++closes === 1) throw new Error('not now') } }))
    const file = await open()
    await expect(file.close()).rejects.toThrow('not now')
    expect(await file.read()).toBe(1)
    await dispose()
    expect(closes).toBe(2)
  })
})
