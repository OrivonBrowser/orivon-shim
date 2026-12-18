// The shim answers as Node on Linux, so a test that holds an errno to the running Node's own answer holds it to
// Linux's number for that code. libuv numbers the same code by the host system (EADDRINUSE is -98 on Linux, -48 on
// macOS, -4091 on Windows), so on another host the number comes from the table the shim ships, which its own test
// holds to Node on Linux (polyfills/tests/constants.test.ts). On a Linux host the number is Node's own, live.

import { constants as hostConstants } from 'node:os'
import shimConstants from '../../polyfills/constants.js'

export const HOST_IS_LINUX = process.platform === 'linux'

/** Node on Linux's negative errno for a system error code (`'EADDRINUSE'` is -98), or undefined when the name is no errno. */
export function linuxErrno (code: unknown): number | undefined {
  if (typeof code !== 'string' || !/^E[A-Z0-9]+$/.test(code)) return undefined
  const number = (HOST_IS_LINUX ? hostConstants.errno as Record<string, number> : shimConstants as Record<string, number | string>)[code]
  return typeof number === 'number' ? -number : undefined
}

/** An errno the host's Node reported for `code`, as Node on Linux numbers it; unchanged on a Linux host and when it is not a number or the code is no errno. */
export function asLinuxErrno (code: unknown, hostErrno: unknown): unknown {
  if (HOST_IS_LINUX || typeof hostErrno !== 'number') return hostErrno
  return linuxErrno(code) ?? hostErrno
}
