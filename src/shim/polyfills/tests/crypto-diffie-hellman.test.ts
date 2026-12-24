import * as node from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Buffer } from 'buffer'
import shim from '../crypto.js'

type Lib = typeof node
const libs = { ours: shim as unknown as Lib, node }

/** What `run` answers or throws, in a form the two libraries' answers compare in. */
function outcome (run: () => unknown): unknown {
  try {
    const value = run()
    return ArrayBuffer.isView(value) ? { bytes: Buffer.from(value as Uint8Array).toString('hex') } : { value }
  } catch (error) {
    const { name, code, message } = error as Error & { code?: string }
    return { name, code, message }
  }
}

function same (run: (lib: Lib) => unknown, label: string): void {
  expect(outcome(() => run(libs.ours)), label).toEqual(outcome(() => run(libs.node)))
}

const PRIME = node.getDiffieHellman('modp2').getPrime()
const X = 'c5e1a9d3f4b7020911223344556677889900aabbccddeeff0102030405060708'
const Y = '3f81000000000000000000000000000000000000000000000000000000000007'
const ENCODINGS = ['hex', 'base64', 'base64url', 'latin1', 'binary', 'buffer', undefined] as const

/** A pair of the group with fixed private keys, so both libraries compute the same bytes. */
function party (lib: Lib, priv: string): node.DiffieHellman {
  const dh = lib.createDiffieHellman(Buffer.from(PRIME) as never)
  dh.setPrivateKey(priv as never, 'hex' as never)
  dh.generateKeys()
  return dh
}

const written = (bytes: Buffer, encoding: string | undefined): Buffer | string => encoding === undefined || encoding === 'buffer' ? bytes : bytes.toString(encoding as BufferEncoding)

describe('DiffieHellman encodings', () => {
  const peer = party(node, Y).getPublicKey() as unknown as Buffer
  const nodePeer = Buffer.from(peer)

  it('computeSecret reads and writes every encoding', () => {
    for (const input of ENCODINGS) {
      for (const output of ENCODINGS) {
        same((lib) => party(lib, X).computeSecret(written(nodePeer, input) as never, input as never, output as never), `${String(input)} to ${String(output)}`)
      }
    }
  })

  it('computeSecret reads any view of the key', () => {
    const copy = new Uint8Array(nodePeer.length + 6)
    copy.set(nodePeer, 3)
    const views = [copy.subarray(3, 3 + nodePeer.length), new DataView(copy.buffer, 3, nodePeer.length), new Uint8Array(nodePeer).buffer]
    for (const view of views) same((lib) => party(lib, X).computeSecret(view as never, null as never, 'hex'), view.constructor.name)
  })

  it('every getter writes every encoding', () => {
    for (const encoding of [...ENCODINGS, 'nope']) {
      for (const method of ['getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey'] as const) {
        same((lib) => party(lib, X)[method](encoding as never), `${method} ${String(encoding)}`)
      }
      same((lib) => party(lib, X).generateKeys(encoding as never), `generateKeys ${String(encoding)}`)
    }
  })

  it('setPublicKey and setPrivateKey read every encoding, and refuse what Node refuses', () => {
    for (const encoding of ENCODINGS) {
      for (const method of ['setPublicKey', 'setPrivateKey'] as const) {
        same((lib) => {
          const dh = lib.createDiffieHellman(Buffer.from(PRIME) as never)
          dh[method](written(Buffer.from(X, 'hex'), encoding) as never, encoding as never)
          return dh[method === 'setPublicKey' ? 'getPublicKey' : 'getPrivateKey']('hex')
        }, `${method} ${String(encoding)}`)
      }
    }
    for (const bad of [1, {}, null, undefined]) same((lib) => party(lib, X).setPublicKey(bad as never), `setPublicKey ${String(bad)}`)
    same((lib) => party(lib, X).setPrivateKey('05', 'nope' as never), 'setPrivateKey nope')
    same((lib) => party(lib, X).computeSecret(5 as never), 'computeSecret 5')
    same((lib) => party(lib, X).computeSecret('05', 'nope' as never), 'computeSecret nope')
  })

  it('an empty key is none', () => {
    same((lib) => { const dh = party(lib, X); dh.setPrivateKey('' as never); return dh.getPrivateKey() }, 'private')
    same((lib) => { const dh = party(lib, X); dh.setPublicKey('' as never); return dh.getPublicKey() }, 'public')
  })

  it('a public key out of range or outside the group', () => {
    const minus = (n: number): Buffer => { const h = Buffer.from(PRIME); h[h.length - 1]! -= n; return h }
    const keys = [Buffer.alloc(0), Buffer.from([0]), Buffer.from([1]), Buffer.from([2]), Buffer.from(PRIME), minus(1), minus(2), Buffer.concat([Buffer.from([1]), PRIME])]
    for (const key of keys) {
      same((lib) => party(lib, X).computeSecret(key as never), key.subarray(-2).toString('hex'))
      same((lib) => lib.createDiffieHellman(Buffer.from(PRIME) as never).computeSecret(key as never), `no keys, ${key.subarray(-2).toString('hex')}`)
      same((lib) => { const dh = lib.getDiffieHellman('modp14'); dh.generateKeys(); return (dh.computeSecret(key as never) as unknown as Buffer).length }, `modp14 ${String(key.length)}`)
    }
  })

  it('a small or an even modulus', () => {
    for (const prime of [[1], [4], [23]]) {
      for (const priv of [undefined, 3]) {
        const make = (lib: Lib): node.DiffieHellman => {
          const dh = lib.createDiffieHellman(Buffer.from(prime) as never)
          if (priv !== undefined) dh.setPrivateKey(Buffer.from([priv]) as never)
          return dh
        }
        same((lib) => make(lib).generateKeys(), `generate ${String(prime)} ${String(priv)}`)
        if (priv !== undefined) same((lib) => make(lib).computeSecret(Buffer.from([2]) as never), `secret ${String(prime)}`)
      }
    }
    same((lib) => lib.createDiffieHellman(Buffer.from('f0'.repeat(64), 'hex') as never).generateKeys(), 'even')
  })
})

describe('DiffieHellman constructors', () => {
  const described = (dh: node.DiffieHellman): unknown => [dh.verifyError, dh.getGenerator('hex'), dh.getPrime('hex'), Object.keys(dh)]

  it('reads the prime and the generator in every encoding', () => {
    for (const encoding of ENCODINGS) {
      for (const create of ['createDiffieHellman', 'DiffieHellman'] as const) {
        same((lib) => described((lib[create] as typeof node.createDiffieHellman)(written(Buffer.from(PRIME), encoding) as never, encoding as never, written(Buffer.from([2]), encoding) as never, encoding as never)), `${create} ${String(encoding)}`)
      }
    }
  })

  it('takes the generator where the encoding was left out, and refuses bad arguments as Node does', () => {
    const cases: unknown[][] = [
      [PRIME], [PRIME, 2], [PRIME, 0], [PRIME, 5], [PRIME, 1], [PRIME, -1], [PRIME, 2.5], [PRIME, {}], [PRIME, Buffer.alloc(0)], [PRIME, Buffer.from([1])],
      [PRIME, '02', 'hex'], [PRIME, '02', 'nope'], [PRIME.toString('hex'), 'nope'], [PRIME.toString('base64'), 'base64'],
      [Buffer.alloc(0)], [Buffer.from([0])], [Buffer.from([1])], [Buffer.from([4])], [Buffer.from([23])], [Buffer.from([23]), 23], [Buffer.from('ff'.repeat(64), 'hex')],
      [null], [{}], [1.5], [1], [-1], [256], [511], [512, '05', 'hex'], [512, Buffer.from([5])]
    ]
    for (const args of cases) same((lib) => described((lib.createDiffieHellman as (...a: unknown[]) => node.DiffieHellman)(...args.map((each) => Buffer.isBuffer(each) ? Buffer.from(each) : each))), String(args.map((each) => String(each).slice(0, 8))))
  })

  it('generates a safe prime of the size asked', () => {
    for (const generator of [2, 5]) {
      const dh = libs.ours.createDiffieHellman(512, generator)
      const check = node.createDiffieHellman(Buffer.from(dh.getPrime() as unknown as Uint8Array), generator)
      expect([dh.verifyError, dh.getPrime().length, check.verifyError]).toEqual([0, 64, 0])
    }
  }, 120_000)

  it('has Node\'s groups, their private keys sized as OpenSSL sizes them', () => {
    for (const name of ['modp1', 'modp2', 'modp5', 'modp14', 'modp15', 'modp16', 'modp17', 'MODP18']) {
      same((lib) => described(lib.getDiffieHellman(name) as never), name)
      // The longest of a few draws: the top byte of a private key may be zero.
      same((lib) => Math.max(...Array.from({ length: 16 }, () => { const dh = lib.getDiffieHellman(name); dh.generateKeys(); return dh.getPrivateKey().length })), `${name} private`)
    }
    same((lib) => lib.getDiffieHellman('nope'), 'unknown')
    same((lib) => lib.getDiffieHellman(1 as never), 'not a string')
    same((lib) => Object.keys(Object.getPrototypeOf(lib.getDiffieHellman('modp1')) as object), 'a group has no setters')
  }, 120_000)

  it('two parties agree', () => {
    const ours = libs.ours.getDiffieHellman('modp14')
    const theirs = node.getDiffieHellman('modp14')
    ours.generateKeys()
    theirs.generateKeys()
    expect(ours.computeSecret(theirs.getPublicKey('hex'), 'hex', 'base64')).toBe(theirs.computeSecret(ours.getPublicKey('base64'), 'base64', 'base64'))
  })
})

describe('ECDH encodings', () => {
  const made = (lib: Lib, priv: string): node.ECDH => { const ecdh = lib.createECDH('prime256v1'); ecdh.setPrivateKey(priv as never, 'hex' as never); return ecdh }
  const peer = Buffer.from(made(node, Y).getPublicKey() as unknown as Buffer)

  it('reads and writes every encoding as Node does', () => {
    for (const encoding of [...ENCODINGS, 'nope']) {
      for (const output of ENCODINGS) {
        same((lib) => made(lib, X).computeSecret(written(peer, encoding === 'nope' ? undefined : encoding) as never, encoding as never, output as never), `${String(encoding)} to ${String(output)}`)
      }
      same((lib) => made(lib, X).getPublicKey(encoding as never), `getPublicKey ${String(encoding)}`)
      same((lib) => made(lib, X).getPublicKey(encoding as never, 'compressed'), `compressed ${String(encoding)}`)
      same((lib) => made(lib, X).getPrivateKey(encoding as never), `getPrivateKey ${String(encoding)}`)
      same((lib) => { const ecdh = lib.createECDH('prime256v1'); (ecdh as unknown as node.DiffieHellman).setPublicKey(written(peer, encoding === 'nope' ? undefined : encoding) as never, encoding as never); return ecdh.getPublicKey('hex') }, `setPublicKey ${String(encoding)}`)
      same((lib) => { const ecdh = lib.createECDH('prime256v1'); ecdh.setPrivateKey(written(Buffer.from(X, 'hex'), encoding === 'nope' ? undefined : encoding) as never, encoding as never); return ecdh.getPublicKey('hex') }, `setPrivateKey ${String(encoding)}`)
    }
    for (const view of [new DataView(new Uint8Array(peer).buffer), new Uint8Array(peer).buffer]) same((lib) => made(lib, X).computeSecret(view as never, null as never, 'hex'), view.constructor.name)
  })
})
