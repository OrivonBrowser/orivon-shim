// A program's questions about its own modules (`dladdr`, `dl_iterate_phdr`, `dlinfo`, `RTLD_NEXT`), answered in the
// thread, from what it has placed. A program linked statically is one module.

import { E } from '../../errno.js'
import { dataAt, functionAt } from '../dynamic/introspect.js'
import { MAIN_HANDLE } from '../dynamic/log.js'
import { LinkError } from '../dynamic/linker.js'
import type { Guest, LocalFamily } from '../types.js'
import { tableOf } from './functions.js'
import { librariesOf } from './static-libraries.js'

const encoder = new TextEncoder()
// A record: size, handle, memory base and size, table base and size, thread-local base, the number of runs of further
// table slots, those runs (first, count), then the path.


/** Sorted numbers as runs of consecutive ones. */
function runs (slots: readonly number[]): number[] {
  const out: number[] = []
  for (const slot of slots) {
    if (out.length > 0 && (out[out.length - 2] as number) + (out[out.length - 1] as number) === slot) out[out.length - 1] = (out[out.length - 1] as number) + 1
    else out.push(slot, 1)
  }
  return out
}

export const modulesFunctions: LocalFamily = (guest: Guest) => ({
  // Writes every record if they all fit, and answers the bytes they take either way.
  dl_modules: (buffer: number, length: number): number => {
    guest.level()
    const session = librariesOf(guest)
    const table = tableOf(guest)
    const modules = session?.linker.modules() ?? [{ handle: MAIN_HANDLE, path: '', memoryBase: 0, memorySize: 0, tableBase: 1, tableSize: Math.max((table?.length ?? 1) - 1, 0), tlsBase: undefined }]
    const records = modules.map((module) => {
      const path = encoder.encode(module.path)
      const further = runs(session?.linker.slotsOf(module.handle) ?? [])
      const words = [0, module.handle, module.memoryBase, module.memorySize, module.tableBase, module.tableSize, module.tlsBase ?? 0, further.length / 2, ...further]
      const record = new Uint8Array((words.length * 4 + path.length + 4) & ~3)
      words[0] = record.length
      const view = new DataView(record.buffer)
      for (const [at, value] of words.entries()) view.setUint32(at * 4, value, true)
      record.set(path, words.length * 4)
      return record
    })
    const total = records.reduce((sum, record) => sum + record.length, 0)
    if (total <= length >>> 0) {
      let at = buffer >>> 0
      for (const record of records) { guest.memory.bytes(at, record.length).set(record); at += record.length }
    }
    return total
  },
  // Writes the module's handle and the name's address to `out`, and the name to `name`. Answers 0 for an address in no module.
  dl_address: (address: number, limit: number, out: number, name: number, nameLength: number): number => {
    guest.level()
    const session = librariesOf(guest)
    const table = tableOf(guest)
    const wanted = address >>> 0
    let found
    if (session === undefined) {
      const isFunction = table !== undefined && wanted < table.length && table.get(wanted) !== null
      if (isFunction || (wanted !== 0 && wanted < limit >>> 0)) found = { handle: MAIN_HANDLE, name: '', address: 0 }
    } else {
      const modules = session.linker.modules()
      found = (table === undefined ? undefined : functionAt(modules, table, wanted)) ?? dataAt(modules, wanted)
    }
    if (found === undefined) return 0
    guest.memory.u32(out >>> 0, found.handle)
    guest.memory.u32((out >>> 0) + 4, found.address)
    const bytes = encoder.encode(found.name).slice(0, Math.max((nameLength >>> 0) - 1, 0))
    const room = guest.memory.bytes(name >>> 0, bytes.length + 1)
    room.set(bytes)
    room[bytes.length] = 0
    return 1
  },
  // `dlclose`: 0, or -1 for what is no open library. `finalize` is the slot of the C library's function that runs what a library
  // registered to be run at its end, given the handle.
  dl_close: (handle: number, finalize: number): number => {
    if (handle >>> 0 === MAIN_HANDLE) return 0
    const session = librariesOf(guest)
    const run = tableOf(guest)?.get(finalize >>> 0) as ((handle: number) => void) | null | undefined
    return session?.close(handle >>> 0, (library) => { run?.(library) }) === true ? 0 : -1
  },
  // `dlsym(RTLD_NEXT)`: `caller` is an address in the data of the module that asks.
  dl_next: (caller: number, namePtr: number, nameLength: number, symbolPtr: number): number => {
    guest.level()
    const session = librariesOf(guest)
    if (session === undefined) return E.NOENT
    const name = guest.memory.string(namePtr, nameLength)
    const asking = dataAt(session.linker.modules(), caller >>> 0)?.handle ?? MAIN_HANDLE
    const next = session.linker.after(asking, name)
    if (next === undefined) return E.NOENT
    try {
      guest.memory.u32(symbolPtr, session.symbol(next, name))
    } catch (error) {
      if (!(error instanceof LinkError)) throw error
      return E.NOENT
    }
    return E.SUCCESS
  }
})
