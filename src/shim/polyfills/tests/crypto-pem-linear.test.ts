// The PEM readers take text from the caller, so the time they take must grow with its length and no faster: a line of
// 80,000 blanks held the page for 2.9 s in `new X509Certificate`, and the header line of a PEM key (`Proc-Type:`, blanks,
// a lone carriage return) for a second under every `create*Key`, where Node answers in a millisecond. Neither failure
// can be counted in steps from outside, since the work sits inside one regular expression, so each shape is read twice
// with the same total number of characters: once as one long line, once as many short ones. A linear reader takes
// about as long for both, and a quadratic one takes as many times longer for the long line as the lines are shorter.
// Only that ratio is asserted, never a number of milliseconds, so the speed of the machine does not matter.

import { describe, expect, it } from 'vitest'
import { readPemBlocks } from '../crypto-asn1.js'
import { X509Certificate, createPrivateKey, createPublicKey } from '../crypto.js'

/** The shortest of `runs` timings of `call`, in milliseconds. */
function shortest (call: () => void, runs = 3): number {
  let best = Infinity
  for (let run = 0; run < runs; run++) {
    const started = performance.now()
    call()
    best = Math.min(best, performance.now() - started)
  }
  return best
}

const LONG = 24_000
const SHORT = 400
const REPEATS = LONG / SHORT
/** A reader of linear time takes about as long for the long line as for all the short ones (it takes less: it makes one call, not many). A quadratic one takes REPEATS times longer, so the bound sits well between. */
const BOUND = 8

/** `shape(n)` is the text with a run of `n` blanks in it; `read` swallows the failure a text that is no key or certificate ends in. */
function grows (shape: (blanks: number) => string, read: (text: string) => unknown): { long: number, short: number } {
  const quietly = (text: string) => () => { try { read(text) } catch { /* the failure is Node's, and is not what is measured */ } }
  const long = shape(LONG)
  const short = shape(SHORT)
  return { long: shortest(quietly(long)), short: shortest(() => { for (let i = 0; i < REPEATS; i++) quietly(short)() }) }
}

describe('a long run of blanks in PEM text is read in linear time', () => {
  it.each([
    ['a line of blanks and one more character, as the whole text', (blanks: number) => `${' '.repeat(blanks)}x`],
    ['a run of blanks before a character in the body of a certificate', (blanks: number) => `-----BEGIN CERTIFICATE-----\nAAAA${' '.repeat(blanks)}x\n-----END CERTIFICATE-----\n`],
    ['a run of tabs before a character in the body of a certificate', (blanks: number) => `-----BEGIN CERTIFICATE-----\nAAAA${'\t'.repeat(blanks)}x\n-----END CERTIFICATE-----\n`],
    ['a run of blanks before a character in the line that opens a block', (blanks: number) => `-----BEGIN CERTIFICATE-----${' '.repeat(blanks)}x\nAAAA\n-----END CERTIFICATE-----\n`]
  ])('X509Certificate: %s', (_label, shape) => {
    const { long, short } = grows(shape, (text) => new X509Certificate(text))
    expect(long).toBeLessThan(BOUND * short)
  })

  it.each([
    ['createPrivateKey', createPrivateKey],
    ['createPublicKey', createPublicKey]
  ])('%s: a header line of blanks and a lone carriage return', (_name, create) => {
    const { long, short } = grows(
      (blanks) => `-----BEGIN RSA PRIVATE KEY-----\nProc-Type:${' '.repeat(blanks)}\rx\ry\nDEK-Info: AES-128-CBC,00\n\nAAAA\n-----END RSA PRIVATE KEY-----\n`,
      create as (text: string) => unknown
    )
    expect(long).toBeLessThan(BOUND * short)
  })

  it('a header line is read as the earlier expression read it: its name, a colon, blanks and a value without line breaks, trimmed', () => {
    const earlier = /^([A-Za-z0-9-]+):\s*(.*)$/
    const alphabet = ['A', 'z', '0', '-', ':', ':', ' ', '\t', '\r', '\u2028', '\u00a0', 'x', '\ufeff', '_']
    let state = 20_251_219
    const next = (): number => { state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0; return state }
    for (let at = 0; at < 6000; at++) {
      let line = ''
      for (let length = next() % 14; length > 0; length--) line += alphabet[next() % alphabet.length]
      // A carriage return that ends the line is part of its line break, not of the line.
      const found = earlier.exec(line.replace(/\r$/, ''))
      const expected = found === null ? {} : { [found[1]!]: found[2]!.trim() }
      const blocks = readPemBlocks(`-----BEGIN KEY-----\n${line}\n\nAAAA\n-----END KEY-----\n`)
      expect(blocks[0]?.headers, JSON.stringify(line)).toEqual(expected)
    }
  })
})
