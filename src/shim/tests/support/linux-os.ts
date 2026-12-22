// The shim answers as Node on Linux, and Node reads its os constants (the signal list and numbers, the dlopen flags) once
// at start from the system it runs on, so the running Node cannot be made to answer as Linux on another host (macOS has
// SIGINFO and numbers SIGUSR2 31, Windows has SIGBREAK and no SIGUSR2). On a Linux host the table is Node's own, live; on
// another it is the shim's, which os.test.ts holds to Node's key for key and value for value in the Linux CI job.

import { constants as hostConstants } from 'node:os'
import { getSystemErrorName } from 'node:util'
import { constants as shimConstants, type OsConstants } from '../../polyfills/os-constants.js'
import { HOST_IS_LINUX, linuxErrno } from './linux-errno.js'

/** `os.constants` as Node on Linux has it: the running Node's on a Linux host, the shim's table elsewhere. */
export const linuxOsConstants: OsConstants = HOST_IS_LINUX ? hostConstants as unknown as OsConstants : shimConstants

/** A signal number the host's Node reported for a signal name, as Node on Linux numbers that signal; unchanged on a Linux host and when no signal has the number. */
export function asLinuxSignal (hostNumber: unknown): unknown {
  if (HOST_IS_LINUX || typeof hostNumber !== 'number') return hostNumber
  const name = Object.entries(hostConstants.signals).find(([, number]) => number === hostNumber)?.[0]
  return name === undefined ? hostNumber : (shimConstants.signals as Record<string, number>)[name] ?? hostNumber
}

/** A negative errno the host's libuv returned (what `process._kill` answers), as Node on Linux numbers that code; unchanged on a Linux host and when the host has no name for it. */
export function asLinuxReturnedErrno (hostErrno: unknown): unknown {
  if (HOST_IS_LINUX || typeof hostErrno !== 'number' || hostErrno >= 0) return hostErrno
  return linuxErrno(getSystemErrorName(hostErrno)) ?? hostErrno
}
