// An app's data may hold any key. An object named like something this package sends (a signal, a key, a mailbox notice)
// arrives as the data it is, as in Node, wherever it sits in a message.

import { afterEach, describe, expect, it } from 'vitest'
import '../../polyfills/crypto-key-object.js'
import { BroadcastChannel } from '../../polyfills/worker-threads.js'
import { createMessageChannel, createPortMail, enableSynchronousPorts, setPortMail, unwrapPorts, wrapPort, wrapPorts } from '../node-port.js'

const sleep = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 30)) }

const SHAPED: ReadonlyArray<[string, unknown]> = [
  ['a signal', { 'orivon:abort-signal': { aborted: true, reason: 'x' }, kept: 1 }],
  ['a public key', { 'orivon:key-object': { type: 'public', bytes: new Uint8Array([1, 2, 3]) } }],
  ['a secret key', { 'orivon:key-object': { type: 'secret', bytes: new Uint8Array([1, 2, 3]) } }],
  ['a mailbox notice', { 'orivon.mail': 1_000_000 }],
  ['a mailbox notice with a text number', { 'orivon.mail': 'x', v: 2 }],
  ['a key already escaped', { '~orivon.mail': 1, 'orivon.mail': 2 }],
  ['a port with memory', { 'orivon.mail.port': 1, in: 2, out: 3 }]
]

const open: Array<{ close: () => void }> = []
afterEach(() => { for (const one of open.splice(0)) one.close() })

describe.each(SHAPED)('data shaped like %s', (_name, value) => {
  const message = { list: [value], top: value }

  it('arrives as it was on a pair of this realm and over a web channel', async () => {
    const { port1, port2 } = createMessageChannel()
    const web = new MessageChannel()
    const near = wrapPort(web.port1)
    const far = wrapPort(web.port2)
    open.push(port1, port2, near, far)
    for (const [from, to] of [[port1, port2], [near, far]] as const) {
      const heard: unknown[] = []
      to.on('message', (got: unknown) => heard.push(got))
      from.postMessage(value)
      from.postMessage(message)
      await sleep()
      expect(heard).toEqual([value, message])
    }
  })

  it('arrives as it was as workerData', () => {
    expect(wrapPorts(structuredClone(unwrapPorts(message)))).toEqual(message)
  })

  it('arrives as it was on a BroadcastChannel', async () => {
    const from = new BroadcastChannel!('reserved-keys')
    const to = new BroadcastChannel!('reserved-keys')
    open.push(from, to)
    const heard = new Promise((resolve) => { to.addEventListener('message', (event) => { resolve((event as MessageEvent).data) }) })
    from.postMessage(message)
    expect(await heard).toEqual(message)
  })
})

describe('a message posted before the other end reads its memory', () => {
  it('is not taken for a notice, and drops no other', async () => {
    enableSynchronousPorts()
    const web = new MessageChannel()
    const [mine, theirs] = createPortMail()!
    setPortMail(web.port1, mine)
    setPortMail(web.port2, theirs)
    const near = wrapPort(web.port1)
    open.push(near)
    near.postMessage('first')
    near.postMessage({ 'orivon.mail': 1_000_000 })
    near.postMessage('last')
    const far = wrapPort(web.port2)
    open.push(far)
    const heard: unknown[] = []
    far.on('message', (value: unknown) => heard.push(value))
    await sleep()
    expect(heard).toEqual(['first', { 'orivon.mail': 1_000_000 }, 'last'])
  })
})
