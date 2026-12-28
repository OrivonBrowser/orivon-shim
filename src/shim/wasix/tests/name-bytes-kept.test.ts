// A name that is not UTF-8 keeps its bytes where the kernel hands it on: the memory of a spawn's file action, and the
// address of a Unix socket.

import { describe, expect, it } from 'vitest'
import { textOfBytes } from '../../fs/name-bytes.js'
import { scratch } from '../kernel/programs/as-child.js'
import { addressBytes, readAddress } from '../kernel/sockets/sockaddr.js'
import { testCall } from './support/kernel-call.js'

/** `c` and a lone Latin-1 e-acute. */
const LATIN = [0x63, 0xe9]

describe('a name that is not UTF-8', () => {
  it('goes into a file action byte for byte', () => {
    const call = testCall()
    const held = scratch(call, call.fds, '/')
    const [at, length] = held.text(textOfBytes(Uint8Array.from(LATIN)))
    expect([...held.call.memory.bytes(at, length)]).toEqual(LATIN)
  })

  it('is read from a socket address and written back byte for byte', () => {
    const call = testCall()
    const given = [3, 0, ...LATIN, 0]
    const at = call.place(given.length)
    call.memory.bytes(at, given.length).set(given)
    const address = readAddress(call, at, given.length)
    expect([...addressBytes(address)]).toEqual(given)
  })
})
