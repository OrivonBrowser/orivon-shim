// A `KeyObject` posted on `worker_threads`' `BroadcastChannel`, beside Node: a key arrives, where the platform's
// structured clone alone gives `{}`.

import { createSecretKey as nodeSecret, generateKeyPairSync as nodePair } from 'node:crypto'
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createPrivateKey, createPublicKey, createSecretKey, type KeyObject } from '../crypto-key-object.js'
import { BroadcastChannel } from '../worker-threads.js'

type Channel = new (name: string) => { postMessage: (message: unknown) => void, onmessage: unknown, close: () => void }

async function sent (Made: Channel, name: string, message: unknown): Promise<{ a: KeyObject[], map: Map<string, KeyObject> }> {
  const from = new Made(name)
  const to = new Made(name)
  try {
    return await new Promise((resolve) => {
      to.onmessage = (event: { data: never }) => { resolve(event.data) }
      from.postMessage(message)
    })
  } finally {
    from.close()
    to.close()
  }
}

const pair = nodePair('ed25519')
const pem = { public: pair.publicKey.export({ type: 'spki', format: 'pem' }), private: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }

describe('a KeyObject on a BroadcastChannel', () => {
  it('arrives as a key of its kind, at any depth and once for each key, as in Node', async () => {
    const sides = [
      { Made: NodeBroadcastChannel as unknown as Channel, keys: [nodeSecret(Buffer.from('abc')), pair.publicKey, pair.privateKey] as unknown as KeyObject[] },
      { Made: BroadcastChannel as unknown as Channel, keys: [createSecretKey('abc'), createPublicKey(pem.public), createPrivateKey(pem.private)] }
    ]
    const seen = []
    for (const [at, { Made, keys }] of sides.entries()) {
      const got = await sent(Made, `keys-${at}`, { a: [...keys, keys[0]], map: new Map([['k', keys[1]!]]) })
      seen.push({
        types: got.a.map((key) => key.type),
        equal: keys.map((key, index) => got.a[index]!.equals(key as never)),
        once: got.a[0] === got.a[3],
        map: got.map.get('k')!.type
      })
    }
    expect(seen[1]).toEqual(seen[0])
    expect(seen[0]!.equal).toEqual([true, true, true])
  })
})
