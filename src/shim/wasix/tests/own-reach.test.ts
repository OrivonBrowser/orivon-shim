// A server with no listener outside: the developer is told who reaches it, once for each port.

import { describe, expect, it, vi } from 'vitest'
import { FamilyNet } from '../kernel/sockets/family.js'

describe('the line about a server only the family reaches', () => {
  it('is printed once for each port, however often that port is listened on', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const net = new FamilyNet({ connect: vi.fn(), listen: vi.fn(), udpBind: vi.fn(), lookup: vi.fn() })
    for (const port of [8080, 8080, 9090, 8080]) net.tellOfOwnReach(port)
    expect(warned.mock.calls.map(([line]) => /port (\d+)/.exec(String(line))?.[1])).toEqual(['8080', '9090'])
    warned.mockRestore()
  })
})
