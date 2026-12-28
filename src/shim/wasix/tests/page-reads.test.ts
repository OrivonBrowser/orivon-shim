// What a program reads of a page's connection is said to the server, but only where the server asked for it.
import { describe, expect, it } from 'vitest'
import type { Kernel } from '../kernel/types.js'
import { PageServer } from '../kernel/sockets/page-server.js'
import type { FromHost, ToHost } from '../kernel/sockets/page-protocol.js'
import { Conduit } from '../kernel/waiting/conduit.js'

function connected () {
  const said: FromHost[] = []
  const port = { onmessage: null as ((e: MessageEvent<ToHost>) => void) | null, postMessage: (m: FromHost) => { said.push(m) } }
  const server = new PageServer({} as Kernel, { path: '/s', port: port as unknown as MessagePort })
  const input = new Conduit()
  server.open(1, input)
  const send = (length: number, report?: boolean): void => {
    port.onmessage?.({ data: { type: 'data', connection: 1, bytes: new Uint8Array(length), files: [], ...(report === undefined ? {} : { report }) } } as unknown as MessageEvent<ToHost>)
  }
  const drained = (): number[] => said.flatMap((m) => m.type === 'drained' ? [m.bytes] : [])
  return { input, send, drained }
}

describe('a connection the page serves', () => {
  it('says what is read once the server has asked', () => {
    const { input, send, drained } = connected()
    send(100)
    input.take(60)
    expect(drained()).toEqual([])
    send(10, true)
    input.take(30)
    input.take(1000)
    expect(drained()).toEqual([30, 20])
  })

  it('says nothing where the server did not ask', () => {
    const { input, send, drained } = connected()
    send(100)
    input.take(100)
    expect(drained()).toEqual([])
  })
})
