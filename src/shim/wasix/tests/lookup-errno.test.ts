// What `resolve` tells the C library of a failed lookup: EAGAIN where no name server answered, which getaddrinfo says as
// EAI_AGAIN, and EHOSTUNREACH where the name does not exist, which it says as EAI_NONAME.

import { describe, expect, it } from 'vitest'
import { E } from '../kernel/errno.js'
import { socketErrno } from '../kernel/sockets/errnos.js'

const refused = (platformCode: string): object => ({ name: 'OrivonError', code: 'unreachable', platformCode })

describe('a failed name lookup', () => {
  it('is one to try again where it did not finish', () => {
    expect(socketErrno(refused('EAI_AGAIN'))).toBe(E.AGAIN)
  })
  it('is a name that does not exist otherwise', () => {
    for (const code of ['ENOTFOUND', 'net::ERR_NAME_NOT_RESOLVED']) expect(socketErrno(refused(code))).toBe(E.HOSTUNREACH)
  })
})
