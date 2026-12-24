// A relay link's frames leave in the order they were asked for: the end and a close without a reset stay behind the
// bytes still waiting for the other end's room, as a socket's FIN stays behind what was written.

import { describe, expect, it } from 'vitest'
import { randomName, RELAY_WINDOW, RelayLink, type LinkEvents } from '../relay-link.js'

/** Two ends of one link: `heard` is what the second was told, in order; it takes each piece a task later. */
function pair (): { sender: RelayLink, heard: Array<string | number>, told: Promise<void> } {
  const name = `orivon-cluster:${randomName()}`
  const heard: Array<string | number> = []
  let done!: () => void
  const told = new Promise<void>((resolve) => { done = resolve })
  const quiet: LinkEvents = { open: () => {}, data: () => {}, end: () => {}, close: () => {} }
  const sender = new RelayLink(name, quiet)
  const receiver: RelayLink = new RelayLink(name, {
    open: () => {},
    data: (bytes) => { heard.push(bytes.length); setTimeout(() => { receiver.ack(bytes.length) }, 0) },
    end: () => { heard.push('end'); done() },
    close: (reset) => { heard.push(reset ? 'reset' : 'close'); done() }
  })
  return { sender, heard, told }
}

const bytesOf = (heard: Array<string | number>): number => heard.reduce<number>((sum, each) => sum + (typeof each === 'number' ? each : 0), 0)

/** More than the window, so the last piece waits for room. */
const MORE = RELAY_WINDOW + 1000

describe('a relay link with bytes waiting for room', () => {
  it('says it will send no more only after them', async () => {
    const { sender, heard, told } = pair()
    const sent = sender.send(new Uint8Array(MORE))
    sender.end()
    await told
    expect([bytesOf(heard), heard.at(-1)]).toEqual([MORE, 'end'])
    await sent
    sender.close(false)
  })

  it('closes only after them where the close is no reset', async () => {
    const { sender, heard, told } = pair()
    const sent = sender.send(new Uint8Array(MORE))
    sender.close(false)
    await told
    expect([bytesOf(heard), heard.at(-1)]).toEqual([MORE, 'close'])
    await sent
  })

  it('keeps the order of two sends and the end', async () => {
    const { sender, heard, told } = pair()
    const sent = [sender.send(new Uint8Array(MORE)), sender.send(new Uint8Array(7))]
    sender.end()
    await told
    expect([bytesOf(heard), heard.at(-2), heard.at(-1)]).toEqual([MORE + 7, 7, 'end'])
    await Promise.all(sent)
    sender.close(false)
  })

  it('is reset at once, and gives up what waits', async () => {
    const { sender, heard, told } = pair()
    const sent = sender.send(new Uint8Array(MORE))
    sender.close(true)
    await expect(sent).rejects.toThrow('relay link closed')
    await told
    expect(heard.at(-1)).toBe('reset')
    expect(bytesOf(heard)).toBeLessThan(MORE)
  })
})
