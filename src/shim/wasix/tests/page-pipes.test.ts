// The pipes that cross a port (../kernel/sockets/page-pipes.ts) against a side that does not keep up: a writer is held,
// what waits is bounded, and a reader that goes is told to the writer.

import { describe, expect, it } from 'vitest'
import { pipeFromPort, pipeToPort, WINDOW } from '../kernel/sockets/page-pipes.js'
import { Conduit } from '../kernel/waiting/conduit.js'

const turn = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 20)) }
const chunk = new Uint8Array(65_536)

/** Writes while the pipe has room, as a program that never stops; answers how much went in. */
async function writeAll (conduit: Conduit, most: number): Promise<number> {
  let written = 0
  for (let idle = 0; written < most && idle < 5;) {
    const took = conduit.put(chunk)
    written += took
    if (took === 0) { idle++; await turn() } else idle = 0
  }
  return written
}

describe('a pipe that is written into the port', () => {
  it('holds the writer of a reader that takes nothing', async () => {
    const { port1, port2 } = new MessageChannel()
    const conduit = new Conduit()
    let posted = 0
    port2.onmessage = ({ data }) => { if (data instanceof Uint8Array) posted += data.length }
    const stop = pipeToPort(conduit, port1, () => { conduit.breakOff() })
    const written = await writeAll(conduit, 16 * WINDOW)
    expect(written).toBeLessThanOrEqual(WINDOW + 2 * conduit.capacity)
    expect(posted).toBeLessThanOrEqual(WINDOW + conduit.capacity)
    stop()
    port2.close()
  })

  it('lets it go on as the bytes are taken, and breaks it when nobody reads', async () => {
    const { port1, port2 } = new MessageChannel()
    const conduit = new Conduit()
    let reading = true
    port2.onmessage = ({ data }) => { if (reading && data instanceof Uint8Array) port2.postMessage(data.length) }
    const stop = pipeToPort(conduit, port1, () => { conduit.breakOff() })
    expect(await writeAll(conduit, 4 * WINDOW)).toBeGreaterThanOrEqual(4 * WINDOW)
    reading = false
    port2.postMessage(false)
    await turn()
    expect(conduit.broken).toBe(true)
    stop()
    port2.close()
  })
})

describe('a pipe that is read from the port', () => {
  it('between two families holds the first writer while the last reader takes nothing', async () => {
    const { port1, port2 } = new MessageChannel()
    const from = new Conduit()
    const to = new Conduit()
    const all = { bytes: 0 }
    const stopIn = pipeFromPort(port2, to, () => { to.end() }, all)
    const stopOut = pipeToPort(from, port1, () => { from.breakOff() })
    expect(await writeAll(from, 16 * WINDOW)).toBeLessThanOrEqual(WINDOW + 3 * from.capacity)
    expect(all.bytes).toBeLessThanOrEqual(WINDOW)
    // Read on: everything moves again.
    let read = 0
    while (read < 2 * WINDOW) {
      const taken = to.take(65_536)
      if (taken === undefined) { from.put(chunk); await turn() } else read += taken.data.length
    }
    to.breakOff()
    await turn()
    expect(from.broken).toBe(true)
    expect(all.bytes).toBe(0)
    stopIn()
    stopOut()
  })

  it('closes a pipe that is sent more than is read, and counts it over the family', async () => {
    const all = { bytes: 0 }
    const pipes = Array.from({ length: 8 }, () => {
      const { port1, port2 } = new MessageChannel()
      let told: unknown
      port1.onmessage = ({ data }) => { if (data === false) told = data }
      const stop = pipeFromPort(port2, new Conduit(), () => {}, all)
      port1.postMessage(new Uint8Array(15 * 1024 * 1024))
      return { stop, port: port1, told: () => told }
    })
    for (let i = 0; i < 200 && pipes.filter((pipe) => pipe.told() === false).length < 4; i++) await turn()
    expect(all.bytes).toBeLessThanOrEqual(64 * 1024 * 1024)
    expect(pipes.filter((pipe) => pipe.told() === false).length).toBeGreaterThanOrEqual(3)
    for (const pipe of pipes) { pipe.stop(); pipe.port.close() }
    expect(all.bytes).toBe(0)
  })

  it('ends, after what was posted, when the other side lets go of the port and says nothing', async () => {
    const { port1, port2 } = new MessageChannel()
    const conduit = new Conduit()
    pipeFromPort(port2, conduit, () => { conduit.end() })
    port1.postMessage(new Uint8Array(3))
    port1.close()
    await turn()
    expect(conduit.bytes).toBe(3)
    expect(conduit.ended).toBe(true)
  })
})
