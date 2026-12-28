// What one call of the cipher engine takes of its memory, and the lengths it refuses: the module counts in C `int`s,
// and its memory never shrinks.

import { createCipheriv, createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { CipherHandle } from '../../polyfills/crypto-cipher-handle.js'
import { cryptoEngine, CryptoEngine, type CryptoExports } from '../engine.js'

const sha = (...parts: Uint8Array[]): string => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest('hex')
const data = new Uint8Array(24 * 1024 * 1024 + 7).map((_, i) => i * 31)

it.each(['aes-256-cbc', 'aes-256-gcm', 'aes-128-ctr', 'chacha20-poly1305'])('encrypts a long piece in one update as Node does, in less room than the piece: %s', (name) => {
  const key = new Uint8Array(name === 'aes-128-ctr' ? 16 : 32).fill(1)
  const iv = new Uint8Array(name.endsWith('cbc') || name.endsWith('ctr') ? 16 : 12).fill(2)
  const ours = new CipherHandle(true, name, key, iv, name === 'chacha20-poly1305' ? 16 : -1)
  const theirs = createCipheriv(name, key, iv, { authTagLength: 16 } as never)
  expect(sha(ours.update(data), ours.final())).toBe(sha(theirs.update(data), theirs.final()))
  expect(cryptoEngine().memory.buffer.byteLength).toBeLessThan(data.length)
})

it('refuses room the module cannot count, and goes on serving', () => {
  const engine = cryptoEngine()
  for (const length of [2 ** 31, 2 ** 31 + 72, 2 ** 32 + 8]) expect(() => engine.withRoom(length, () => {})).toThrow(RangeError)
  const cipher = new CipherHandle(true, 'aes-128-ctr', new Uint8Array(16), new Uint8Array(16), -1)
  expect(cipher.update(new Uint8Array(16))).toHaveLength(16)
})

it('keeps the room it holds when the module has none for a longer piece', () => {
  const released: number[] = []
  let full = false
  const exports = {
    memory: new WebAssembly.Memory({ initial: 1 }),
    _initialize: () => {},
    orv_malloc: () => full ? 0 : 1024,
    orv_release: (pointer: number) => { released.push(pointer) }
  } as unknown as CryptoExports
  const engine = new CryptoEngine(exports)
  engine.withScratch(16, () => {})
  full = true
  expect(() => engine.withScratch(50_000, () => {})).toThrow(RangeError)
  expect(released).toEqual([])
  expect(() => engine.withScratch(50_000, () => {})).toThrow(RangeError)
  expect(engine.withScratch(16, (at) => at)).toBe(1024)
})

it('refuses a piece longer than Node takes, before anything is copied', () => {
  const cipher = new CipherHandle(true, 'aes-128-ctr', new Uint8Array(16), new Uint8Array(16), -1)
  const long = { length: 2 ** 31 } as Uint8Array
  expect(() => cipher.update(long)).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
  const sealed = new CipherHandle(true, 'aes-128-gcm', new Uint8Array(16), new Uint8Array(12), -1)
  expect(() => sealed.setAAD(long, -1)).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }))
})
