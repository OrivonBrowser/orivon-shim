// A message nested far deeper than a stack goes: a port delivers what it can read, and says `'messageerror'` for a record
// it cannot, and goes on.

import { describe, expect, it } from 'vitest'
import { mapDeep } from '../deep-map.js'
import { enableSynchronousPorts, receiveMessageOnPort, setPortMail, wrapPort, type NodeMessagePort } from '../node-port.js'
import { encode, INLINE, Mailbox } from '../port-mailbox.js'

const DEPTH = 200_000

/** `inner` inside `DEPTH` arrays, one in the next. */
function deep (inner: unknown): unknown[] {
  let value = [inner]
  for (let at = 1; at < DEPTH; at++) value = [value]
  return value
}

/** The serialized form of the same, written by hand: the serializer itself would not get to the bottom. */
function deepRecord (): Uint8Array {
  const open = [0x41, 0x01]
  const close = [0x24, 0x00, 0x01]
  return Uint8Array.from([0xff, 0x0f, ...Array.from({ length: DEPTH }, () => open).flat(), 0x30, ...Array.from({ length: DEPTH }, () => close).flat()])
}

function reading (): { port: NodeMessagePort, send: (bytes: Uint8Array) => void, close: () => void } {
  enableSynchronousPorts()
  const channel = new MessageChannel()
  const box = new Mailbox()
  setPortMail(channel.port2, { in: box.buffer, out: new Mailbox().buffer })
  const port = wrapPort(channel.port2)
  return {
    port,
    send: (bytes) => { channel.port1.postMessage({ 'orivon.mail': box.write(INLINE, bytes)?.seq }) },
    close: () => { port.close(); channel.port1.close() }
  }
}

describe('a deeply nested message', () => {
  it('is walked to the bottom, and converted there', () => {
    const marked = { mark: true }
    let found = mapDeep(deep(marked), (item) => item === marked ? 'seen' : item)
    while (Array.isArray(found)) found = found[0]
    expect(found).toBe('seen')
    const same = deep(1)
    expect(mapDeep(same, (item) => item)).toBe(same)
  })

  it('that cannot be read is a messageerror, and the next one is delivered', async () => {
    const { port, send, close } = reading()
    const heard: string[] = []
    await new Promise<void>((resolve) => {
      port.on('messageerror', (error) => { heard.push((error as Error).name) })
      port.on('message', (message) => { heard.push(String(message)); resolve() })
      send(deepRecord())
      send(encode('next')!)
    })
    expect(heard).toEqual(['RangeError', 'next'])
    close()
  })

  it('that cannot be read is thrown to receiveMessageOnPort', () => {
    const { port, send, close } = reading()
    send(deepRecord())
    expect(() => receiveMessageOnPort(port)).toThrow(RangeError)
    close()
  })
})
