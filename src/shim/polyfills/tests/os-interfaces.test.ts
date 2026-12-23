// `os.networkInterfaces()` answers at once and the browser's `localAddresses()` later: asked once, only where the site
// holds a permission to listen on the network, and until the answer is there, or without it, loopback alone.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function install (held: string[], addresses = true): { asked: number } {
  const seen = { asked: 0 }
  const localAddresses = async (): Promise<unknown> => {
    seen.asked++
    return [{ address: '192.168.1.20', family: 'IPv4' }, { address: '2001:db8::20', family: 'IPv6' }]
  }
  ;(globalThis as GlobalWithOrivon).orivon = {
    app: { grants: async () => held.map((capability) => ({ capability })) },
    net: addresses ? { localAddresses } : {}
  } as unknown as Orivon
  return seen
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const load = async (): Promise<typeof import('../os.js')> => await import('../os.js')
const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('os.networkInterfaces over orivon.net.localAddresses', () => {
  it.each(['tcp.listen.network', 'udp.bind.network'])('with %s, lists loopback at first and the computer\'s addresses once the browser answers, asking once', async (held) => {
    const seen = install([held])
    const os = await load()
    expect(Object.keys(os.networkInterfaces())).toEqual(['lo'])
    await settled()
    expect(os.networkInterfaces().eth0).toEqual([
      { address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.20/24' },
      { address: '2001:db8::20', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: false, cidr: '2001:db8::20/64', scopeid: 0 }
    ])
    await settled()
    expect(seen.asked).toBe(1)
  })

  it('asks nothing without a permission to listen on the network, and looks again at a later call', async () => {
    const held = ['tcp.listen.local', 'tcp.connect']
    const seen = install(held)
    const os = await load()
    os.networkInterfaces()
    await settled()
    expect(Object.keys(os.networkInterfaces())).toEqual(['lo'])
    expect(seen.asked).toBe(0)
    await settled()
    held.push('tcp.listen.network')
    os.networkInterfaces()
    await settled()
    expect(Object.keys(os.networkInterfaces())).toEqual(['lo', 'eth0'])
  })

  it('lists loopback alone in a browser without the call', async () => {
    install(['tcp.listen.network'], false)
    const os = await load()
    os.networkInterfaces()
    await settled()
    expect(Object.keys(os.networkInterfaces())).toEqual(['lo'])
  })

})
