// The errno numbers socket calls answer, by their POSIX names, and what an orivon.net rejection becomes: the errno the
// C library's callers know. A denial is ACCES whatever was denied, as the broker keeps it uniform; a revoked grant is
// a denial too.

import { PathError } from '../../../wasi/fds.js'
import { refuse } from '../errno.js'
import { E } from '../../errno.js'

export { E }

export function fail (name: keyof typeof E): never {
  return refuse(E[name] as number)
}

export function failWith (errno: number): never {
  return refuse(errno)
}

const BY_PLATFORM: Readonly<Record<string, keyof typeof E>> = {
  ECONNREFUSED: 'CONNREFUSED',
  ECONNRESET: 'CONNRESET',
  ECONNABORTED: 'CONNABORTED',
  EADDRINUSE: 'ADDRINUSE',
  EADDRNOTAVAIL: 'ADDRNOTAVAIL',
  EAFNOSUPPORT: 'AFNOSUPPORT',
  // A lookup no name server answered: the C library says EAI_AGAIN of it.
  EAI_AGAIN: 'AGAIN',
  EHOSTUNREACH: 'HOSTUNREACH',
  ENETUNREACH: 'NETUNREACH',
  ENETDOWN: 'NETDOWN',
  ETIMEDOUT: 'TIMEDOUT',
  EPIPE: 'PIPE',
  EMSGSIZE: 'MSGSIZE',
  EACCES: 'ACCES',
  EPERM: 'ACCES'
}

const BY_CODE: Readonly<Record<string, keyof typeof E>> = {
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
  // A Node-shaped error carries the platform's code as its own.
  const platform = typeof platformCode === 'string' ? platformCode : code
  if (typeof platform === 'string' && platform in BY_PLATFORM) return E[BY_PLATFORM[platform] as keyof typeof E] as number
  if (typeof code === 'string' && code in BY_CODE) return E[BY_CODE[code] as keyof typeof E] as number
  return E.IO as number
}
