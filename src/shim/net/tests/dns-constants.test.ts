// The values `dns` and `dns/promises` export as data are Node 24's own, read here from Node's modules beside the
// shim's: an app that compares `error.code` with `dns.NODATA` or passes `dns.ADDRCONFIG` in `hints` reads what it
// reads in Node.

import nodeDns from 'node:dns'
import nodeDnsPromises from 'node:dns/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** The members of a Node module that are data: not a function, not the `promises` namespace. */
function dataOf (module: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(module).filter(([name, value]) => typeof value !== 'function' && name !== 'promises'))
}

/** The three hint flags as Node on Linux numbers them, the system the shim answers for: they are getaddrinfo's own flags, so Node on macOS and Windows gives `ADDRCONFIG` 1024, `ALL` 256 and `V4MAPPED` 2048. On a Linux host the host's Node is read instead. */
const LINUX_HINTS = { ADDRCONFIG: 32, ALL: 16, V4MAPPED: 8 }

/** The data of the host's `dns`, its hint flags as Node on Linux has them. */
const asOnLinux = (data: Record<string, unknown>): Record<string, unknown> => HOST_IS_LINUX ? data : { ...data, ...LINUX_HINTS }

describe('the constants of dns', () => {
  it('are the 27 Node has, with its values: the error codes as strings and the three hint flags as numbers', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = {} as unknown as Orivon
    const dns = await import('../dns.js')
    const expected = asOnLinux(dataOf(nodeDns as unknown as Record<string, unknown>))
    expect(Object.keys(expected)).toHaveLength(27)
    expect(expected.ADDRCONFIG).toBe(32)
    expect(expected.NODATA).toBe('ENODATA')
    expect(dataOf(dns.default as unknown as Record<string, unknown>)).toEqual(expected)
    expect(Object.fromEntries(Object.keys(expected).map((name) => [name, (dns as unknown as Record<string, unknown>)[name]]))).toEqual(expected)
  })

  it('are what a failed resolver call carries as its code, so a comparison matches', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = { net: { lookup: async () => [] } } as unknown as Orivon
    const dns = await import('../dns.js')
    const error = await dns.promises.resolve4('absent.example').then(() => undefined, (failed: unknown) => failed as { code: string })
    expect(error?.code).toBe(dns.NOTFOUND)
    expect(error?.code).toBe(nodeDns.NOTFOUND)
  })
})

describe('the constants of dns/promises', () => {
  it('are the 24 Node has, the error codes alone: the hint flags are not exported there', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = {} as unknown as Orivon
    const dns = await import('../dns.js')
    const dnsPromises = await import('../dns-promises.js')
    const expected = dataOf(nodeDnsPromises as unknown as Record<string, unknown>)
    expect(Object.keys(expected)).toHaveLength(24)
    expect(expected).not.toHaveProperty('ADDRCONFIG')
    expect(dataOf(dnsPromises.default as unknown as Record<string, unknown>)).toEqual(expected)
    expect(dataOf(dns.promises as unknown as Record<string, unknown>)).toEqual(expected)
    expect(Object.fromEntries(Object.keys(expected).map((name) => [name, (dnsPromises as unknown as Record<string, unknown>)[name]]))).toEqual(expected)
  })

  it('leave the three hint flags out of the namespace, so a named import of one fails the build as it fails in Node', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = {} as unknown as Orivon
    const dnsPromises = await import('../dns-promises.js') as unknown as Record<string, unknown>
    for (const name of ['ADDRCONFIG', 'ALL', 'V4MAPPED']) expect(name in dnsPromises).toBe(false)
  })
})
