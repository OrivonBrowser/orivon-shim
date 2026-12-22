// The errno numbers socket calls answer, by their POSIX names, and what an orivon.net rejection becomes: the errno the
// C library's callers know. A denial is ACCES whatever was denied, as the broker keeps it uniform; a revoked grant is
// a denial too.

import { errnoName } from '../../../wasi/errno.js'
import { PathError } from '../../../wasi/fds.js'

const NAMES = [
  'ACCES', 'ADDRINUSE', 'ADDRNOTAVAIL', 'AFNOSUPPORT', 'AGAIN', 'ALREADY', 'BADF', 'CONNABORTED', 'CONNREFUSED',
  'CONNRESET', 'DESTADDRREQ', 'FAULT', 'HOSTUNREACH', 'INPROGRESS', 'INVAL', 'IO', 'ISCONN', 'MFILE', 'MSGSIZE',
  'NETDOWN', 'NETUNREACH', 'NOBUFS', 'NODEV', 'NOENT', 'NOPROTOOPT', 'NOTCONN', 'NOTSOCK', 'NOTSUP', 'PIPE',
  'TIMEDOUT'
] as const

export type ErrnoName = typeof NAMES[number]

function numberOf (name: ErrnoName): number {
  for (let value = 0; value < 80; value++) if (errnoName(value) === name) return value
  throw new Error(`no errno ${name}`)
}

export const E = Object.fromEntries(NAMES.map((name) => [name, numberOf(name)])) as Readonly<Record<ErrnoName, number>>

export function fail (name: ErrnoName): never {
  throw new PathError(E[name])
}

export function failWith (errno: number): never {
  throw new PathError(errno)
}

const BY_PLATFORM: Readonly<Record<string, ErrnoName>> = {
  ECONNREFUSED: 'CONNREFUSED',
  ECONNRESET: 'CONNRESET',
  ECONNABORTED: 'CONNABORTED',
  EADDRINUSE: 'ADDRINUSE',
  EADDRNOTAVAIL: 'ADDRNOTAVAIL',
  EHOSTUNREACH: 'HOSTUNREACH',
  ENETUNREACH: 'NETUNREACH',
  ENETDOWN: 'NETDOWN',
  ETIMEDOUT: 'TIMEDOUT',
  EPIPE: 'PIPE',
  EMSGSIZE: 'MSGSIZE',
  EACCES: 'ACCES',
  EPERM: 'ACCES'
}

const BY_CODE: Readonly<Record<string, ErrnoName>> = {
  denied: 'ACCES',
  revoked: 'ACCES',
  unreachable: 'HOSTUNREACH',
  timeout: 'TIMEDOUT',
  reset: 'CONNRESET',
  closed: 'BADF',
  limit: 'NOBUFS',
  invalid: 'INVAL',
  notFound: 'NOENT',
  unavailable: 'NETDOWN'
}

export function socketErrno (error: unknown): number {
  if (error instanceof PathError) return error.errno
  const { code, platformCode } = typeof error === 'object' && error !== null ? error as { code?: unknown, platformCode?: unknown } : {}
  if (typeof platformCode === 'string' && platformCode in BY_PLATFORM) return E[BY_PLATFORM[platformCode] as ErrnoName]
  if (typeof code === 'string' && code in BY_CODE) return E[BY_CODE[code] as ErrnoName]
  return E.IO
}
