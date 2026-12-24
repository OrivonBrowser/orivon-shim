import * as node from 'node:crypto'
import { describe, expect, it } from 'vitest'
import shim from '../crypto.js'

type Lib = typeof node
const ours = shim as unknown as Lib

/** What `run` answers or throws, in a form the two libraries' answers compare in. */
function outcome (run: () => unknown): unknown {
  try {
    const value = run()
    return ArrayBuffer.isView(value) ? Buffer.from(value as Uint8Array).toString('hex') : value
  } catch (error) {
    return (error as Error & { code?: string }).code
  }
}

const same = (run: (lib: Lib) => unknown, label: string): void => { expect(outcome(() => run(ours)), label).toEqual(outcome(() => run(node))) }

describe('the `encoding` of a key given as text', () => {
  const pair = node.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const der = node.createPrivateKey(pair.privateKey).export({ type: 'pkcs8', format: 'der' })
  const inText = (value: string | Buffer, encoding: BufferEncoding): string => Buffer.from(value as string).toString(encoding)
  const encodings: BufferEncoding[] = ['hex', 'base64', 'latin1']

  it('is how Node reads the key, a PEM and a DER alike', () => {
    for (const encoding of encodings) {
      same((lib) => lib.sign('sha256', Buffer.from('data'), { key: inText(pair.privateKey, encoding), encoding } as never), `sign ${encoding}`)
      same((lib) => lib.createPrivateKey({ key: der.toString(encoding), format: 'der', type: 'pkcs8', encoding }).export({ type: 'pkcs8', format: 'pem' }), `der ${encoding}`)
      // A PEM as it is, said to be in an encoding it is not in: Node reads no key out of it.
      same((lib) => lib.publicEncrypt({ key: pair.publicKey, encoding } as never, Buffer.from('a')).length, `plain PEM said to be ${encoding}`)
    }
  })

  it('an empty encoding and `buffer` are UTF-8 for a secret', () => {
    for (const encoding of ['', 'buffer', 'utf8', 'hex', 'nope']) {
      same((lib) => lib.createSecretKey('c0ffee', encoding as never).export(), `createSecretKey ${encoding}`)
    }
  })
})
