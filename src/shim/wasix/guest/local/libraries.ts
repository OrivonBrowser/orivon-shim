// Loading a library into this thread's instance, and finding what it exports. Answered here, because it works on the
// thread's own table; the kernel finds the files and keeps the record (kernel/calls/libraries.ts).

import { E } from '../../errno.js'
import { LinkError } from '../dynamic/linker.js'
import { MAIN_HANDLE } from '../dynamic/log.js'
import type { Guest, LocalFamily } from '../types.js'
import { listedSymbol, NEEDS, librariesOf } from './static-libraries.js'
import { staticSymbol } from './static-symbols.js'

const encoder = new TextEncoder()

/** The text `dlerror` reports, cut to the program's buffer and ended with a zero. */
function report (guest: Guest, message: string, buffer: number, length: number): number {
  if (length > 0) {
    const bytes = encoder.encode(message).slice(0, length - 1)
    const room = guest.memory.bytes(buffer, bytes.length + 1)
    room.set(bytes)
    room[bytes.length] = 0
  }
  return E.NOEXEC
}

export const librariesFunctions: LocalFamily = (guest) => ({
  dlopen: (path: number, pathLength: number, flags: number, errorBuffer: number, errorLength: number, libraryPath: number, libraryPathLength: number, handlePtr: number) => {
    // A null name is the program itself, which a static one is too.
    if (path === 0) {
      guest.memory.u32(handlePtr, MAIN_HANDLE)
      return E.SUCCESS
    }
    // A name outside memory is that, not a library that failed to load.
    guest.memory.bytes(path, pathLength)
    const session = librariesOf(guest) ?? guest.libraries?.()
    if (session === undefined) return report(guest, NEEDS, errorBuffer, errorLength)
    const answer = session.open(path, pathLength, libraryPath, libraryPathLength, flags)
    if ('message' in answer) return report(guest, answer.message, errorBuffer, errorLength)
    guest.memory.u32(handlePtr, answer.handle)
    return E.SUCCESS
  },
  dlsym: (handle: number, namePtr: number, nameLength: number, errorBuffer: number, errorLength: number, symbolPtr: number) => {
    guest.level()
    const session = librariesOf(guest)
    const name = guest.memory.string(namePtr, nameLength)
    if (session === undefined) {
      // 0 is RTLD_DEFAULT.
      const found = handle >>> 0 === 0 || handle >>> 0 === MAIN_HANDLE ? staticSymbol(guest, name) ?? listedSymbol(guest, name) : undefined
      if (found === undefined) return report(guest, `failed to resolve symbol: undefined symbol: ${name}`, errorBuffer, errorLength)
      guest.memory.u32(symbolPtr, found)
      return E.SUCCESS
    }
    try {
      // RTLD_DEFAULT is 0: every module.
      if (session.linker.lookup(handle >>> 0, name) === undefined) return report(guest, `failed to resolve symbol: undefined symbol: ${name}`, errorBuffer, errorLength)
      guest.memory.u32(symbolPtr, session.symbol(handle >>> 0, name))
    } catch (error) {
      if (!(error instanceof LinkError)) throw error
      return report(guest, `failed to resolve symbol: ${error.message}`, errorBuffer, errorLength)
    }
    return E.SUCCESS
  },
  // The C library's `dlclose` only asks whether the handle is one; nothing is unloaded. The program's own handle is one.
  dl_invalid_handle: (handle: number) => {
    guest.level()
    return handle >>> 0 === MAIN_HANDLE || librariesOf(guest)?.linker.has(handle >>> 0) === true ? E.SUCCESS : E.NOEXEC
  }
})
