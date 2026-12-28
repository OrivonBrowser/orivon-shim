// What becomes of files that cross to the page's server (../kernel/sockets/page-files.ts) when a side goes at a bad moment:
// a pipe lives on as a descriptor does, and nobody is left waiting at the other end of one.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Budget } from '../kernel/budget.js'
import { holdFile } from '../kernel/descriptors.js'
import { Ancillary } from '../kernel/sockets/ancillary.js'
import { familyNet } from '../kernel/sockets/family.js'
import { flightsOf } from '../kernel/sockets/flights.js'
import { type PageConnection, PageServer } from '../kernel/sockets/page-server.js'
import { WINDOW } from '../kernel/sockets/page-pipes.js'
import type { FromHost, PassedFile, ToHost } from '../kernel/sockets/page-protocol.js'
import type { Call, Kernel, OpenFile } from '../kernel/types.js'
import { Conduit } from '../kernel/waiting/conduit.js'
import { createPipe } from '../kernel/waiting/pipe.js'
import { drain } from './support/page-server.js'

const turn = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 20)) }
const call = { wait: async (_on: unknown, check: () => unknown) => check() } as unknown as Call

function connected () {
  const said: FromHost[] = []
  const port = { onmessage: null as ((e: MessageEvent<ToHost>) => void) | null, postMessage: (m: FromHost) => { said.push(m) } }
  const kernel = { options: {} } as unknown as Kernel
  const server = new PageServer(kernel, { path: '/s', port: port as unknown as MessagePort })
  const connection = server.open(1, new Conduit())
  const hear = (data: ToHost): void => { port.onmessage?.({ data } as MessageEvent<ToHost>) }
  const pass = async (file: OpenFile, text = 'x'): Promise<Extract<PassedFile, { kind: 'pipe' }>> => {
    const attached = new Ancillary({ pid: 1, uid: 1, gid: 1 }, [file], undefined, flightsOf(kernel))
    await connection.send(call, new TextEncoder().encode(text), { dontWait: false, attached })
    return (said.at(-1) as Extract<FromHost, { type: 'data' }>).files?.[0] as Extract<PassedFile, { kind: 'pipe' }>
  }
  return { said, kernel, connection, hear, pass }
}

/** A pipe with one descriptor of each end, closed by what is answered. */
function pipe () {
  const [reading, writing] = createPipe(new Budget(Infinity)) as unknown as [OpenFile, OpenFile]
  return { reading, writing, closeReading: holdFile(reading), closeWriting: holdFile(writing), queue: (writing as unknown as { pipe: Conduit }).pipe }
}

const text = (queue: Conduit): string => new TextDecoder().decode(queue.take(100)?.data)
const closers: Record<string, (connection: PageConnection, hear: (data: ToHost) => void) => void> = {
  'the program closes': (connection) => { connection.close() },
  'the server closes': (_, hear) => { hear({ type: 'close', connection: 1 }) }
}

afterEach(() => { vi.useRealTimers() })

describe('a pipe the program passed', () => {
  it.each(Object.keys(closers))('goes on after %s the connection it came over', async (who) => {
    const { connection, hear, pass } = connected()
    const { writing, closeWriting, queue } = pipe()
    const { port } = await pass(writing)
    void closeWriting()
    closers[who]?.(connection, hear)
    port.postMessage(new TextEncoder().encode('pasted'))
    port.postMessage(null)
    await turn()
    expect(text(queue)).toBe('pasted')
    expect(queue.ended).toBe(true)
  })

  it('is given whole to the server when the program closes everything at once', async () => {
    const { connection, pass } = connected()
    const { reading, closeReading, closeWriting, queue } = pipe()
    const { port } = await pass(reading)
    queue.put(new TextEncoder().encode('all of it'))
    connection.close()
    void closeReading()
    void closeWriting()
    expect(await drain(port)).toBe('all of it')
  })

  it('does not end for the program that keeps the same end open', async () => {
    const { pass } = connected()
    const { writing, closeWriting, queue } = pipe()
    const { port } = await pass(writing)
    port.postMessage(null)
    await turn()
    expect(queue.ended).toBe(false)
    void closeWriting()
    expect(queue.ended).toBe(true)
  })

  it('ends when the server lets go of its port', async () => {
    const { pass } = connected()
    const { writing, closeWriting, queue } = pipe()
    const { port } = await pass(writing)
    void closeWriting()
    port.close()
    await turn()
    expect(queue.ended).toBe(true)
  })

  it('has no message of its own without a byte, as on Linux', async () => {
    const { said, pass } = connected()
    const { writing, closeWriting, queue } = pipe()
    await pass(writing, '')
    expect(said.map((message) => message.type)).toEqual(['open'])
    void closeWriting()
    expect(queue.ended).toBe(true)
  })
})

describe('a pipe the server sent', () => {
  it.each(['write', 'read'] as const)('for a program that is gone is ended: its %s end', async (end) => {
    const { connection, hear } = connected()
    connection.close()
    const { port1, port2 } = new MessageChannel()
    const answers: unknown[] = []
    port1.onmessage = ({ data }) => { answers.push(data) }
    hear({ type: 'data', connection: 1, bytes: new Uint8Array(1), files: [{ kind: 'pipe', end, port: port2 }] })
    await turn()
    expect(answers[0]).toBe(end === 'write' ? null : false)
    port1.close()
  })

  it('holds the family until the server took what was written, and no longer once it takes nothing', async () => {
    const { connection, kernel, hear } = connected()
    const { port1, port2 } = new MessageChannel()
    hear({ type: 'data', connection: 1, bytes: new Uint8Array(1), files: [{ kind: 'pipe', end: 'write', port: port2 }] })
    const taken = connection.input.take(1)?.attached as Ancillary
    const writing = taken.files[0]?.file as unknown as { pipe: Conduit }
    for (let left = WINDOW + 60_000; left > 0;) {
      const took = writing.pipe.put(new Uint8Array(Math.min(left, 60_000)))
      left -= took
      if (took === 0) await turn()
    }
    taken.drop()
    let flushed = false
    void familyNet(kernel).flushed().then(() => { flushed = true })
    await turn()
    expect(flushed).toBe(false)
    expect((await drain(port1)).length).toBe(WINDOW + 60_000)
    await turn()
    expect(flushed).toBe(true)
  })
})
