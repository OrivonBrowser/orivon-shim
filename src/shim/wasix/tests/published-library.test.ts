// Calls the published WASIX C library makes and the library the fixtures are built with does not: a program built
// elsewhere still finds the answers it reads.

import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { E } from '../errno.js'
import { socketsCalls } from '../kernel/calls/sockets.js'
import { createSocketPair } from '../kernel/sockets/unix.js'
import type { Call } from '../kernel/types.js'

function errnoOf (run: () => unknown): unknown {
  try {
    return run()
  } catch (error) {
    return (error as { errno?: unknown }).errno
  }
}

describe('getsockname and getpeername of a Unix socket', () => {
  // The library reads ENOTSOCK as AF_UNIX, and any address as an internet socket's, which libuv then opens as TCP.
  it.each(['sock_addr_local', 'sock_addr_peer'] as const)('%s answers that it has no address of the network', (name) => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1 }))
    const [file] = createSocketPair('stream')
    const call = { memory, fds: { need: () => ({ file }) } } as unknown as Call
    expect(errnoOf(() => (socketsCalls[name] as (...args: unknown[]) => unknown)(call, 3, 16))).toBe(E.NOTSOCK)
  })
})
