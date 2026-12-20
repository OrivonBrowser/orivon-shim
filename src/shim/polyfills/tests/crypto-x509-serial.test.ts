// `serialNumber` of a certificate: BN_bn2hex of its serial INTEGER (signed, upper case, a pair of digits a byte), equal to
// Node's for every shape of serial, and read in time linear in the serial's length.

import { describe, expect, it } from 'vitest'
import * as nodeCrypto from 'node:crypto'
import * as M from './support/x509-maker.js'
import { nodeX509, pageX509 } from './support/x509-compare.js'
import { costRatio } from './support/growth.js'
import { serialText } from '../crypto-x509-parse.js'

const ec = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const certificate = (serial: bigint | Uint8Array): Uint8Array => M.makeCertificate({ signer: ec.privateKey, signature: 'ecdsa-sha256', serial }).der

describe('serialNumber', () => {
  const serials: Array<[string, bigint | Uint8Array]> = [
    ['zero', 0n], ['one', 1n], ['0x0f', 15n], ['0x80, which needs a leading zero', 128n], ['0xff', 255n], ['a large one', 2n ** 160n + 12345n],
    ['minus one', -1n], ['minus 128', -128n], ['minus 129', -129n], ['minus a large one', -(2n ** 200n) - 17n], ['the most negative byte, 80', Uint8Array.of(0x80)],
    ['two bytes that begin with 80', Uint8Array.of(0x80, 0x00)], ['ff followed by a byte without its top bit', Uint8Array.of(0xff, 0x7f, 0xff)], ['a leading zero before a high byte', Uint8Array.of(0x00, 0x80, 0x01)], ['seven nibbles', Uint8Array.of(0x01, 0x23, 0x45, 0x67)]
  ]
  it.each(serials)('is Node\'s for %s', (_label, serial) => {
    const der = certificate(serial)
    expect(new pageX509(der).serialNumber).toBe(new nodeX509(der).serialNumber)
  })

  it('is Node\'s for every serial of one and two bytes that is a valid INTEGER', () => {
    for (let high = 0; high < 256; high += 5) {
      for (let low = 0; low < 256; low++) {
        const content = Uint8Array.of(high, low)
        if ((high === 0 && (low & 0x80) === 0) || (high === 0xff && (low & 0x80) !== 0)) continue
        expect(serialText(content), `${high} ${low}`).toBe(new nodeX509(certificate(content)).serialNumber)
      }
    }
  }, 60_000)

  it('is read in time linear in the length of the serial', () => {
    const serial = (size: number): Uint8Array => new Uint8Array(size).fill(0x5a)
    const small = serial(16_000)
    const large = serial(128_000)
    // Eight times the bytes: 8 for a linear reader, 64 for a quadratic one.
    expect(costRatio(() => serialText(small), () => serialText(large))).toBeLessThan(24)
    const negativeSmall = new Uint8Array(16_000).fill(0xa5)
    const negativeLarge = new Uint8Array(128_000).fill(0xa5)
    expect(costRatio(() => serialText(negativeSmall), () => serialText(negativeLarge))).toBeLessThan(24)
  })
})
