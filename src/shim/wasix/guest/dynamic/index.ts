// A program built to load libraries (one with a `dylink.0` section) is instantiated by this part, which gives it the
// memory and table bases it imports, and keeps its libraries in step with the other threads'.

import type { Link } from '../link.js'
import type { Guest } from '../types.js'
import { Session } from './session.js'

const sessions = new WeakMap<Guest, Session>()

/** The session of a guest whose program loads libraries; undefined for every other. */
export function sessionOf (guest: Guest): Session | undefined {
  return sessions.get(guest)
}

export async function instantiateDynamic (guest: Guest, link: Link): Promise<WebAssembly.Instance> {
  const session = new Session(guest, link)
  sessions.set(guest, session)
  guest.onLibraries = () => { session.attend() }
  // Set before the session starts, which may replay closures of other threads.
  guest.table = session.linker.table
  guest.stackPointer = session.linker.stackPointer
  guest.stackLow = session.linker.stackLow
  guest.lookup = (name) => session.linker.anyExport(name)
  guest.cppTag = session.linker.cppTag
  guest.publishClosure = (...closure) => session.publishClosure(...closure)
  guest.publishClosureFree = (slot) => session.publishClosureFree(slot)
  guest.publishClear = (slots) => session.publishClear(slots)
  session.start()
  return session.linker.mainInstance
}

/** The function table of the running program: imported by a program that loads libraries, its own export otherwise. */
export function functionTable (guest: Guest): WebAssembly.Table | undefined {
  return sessions.get(guest)?.linker.table ?? guest.instance.exports.__indirect_function_table as WebAssembly.Table | undefined
}

/** `count` new slots at the end of the table, the same in every thread: what a closure is put in. */
export function reserveTableSlots (guest: Guest, count: number): number {
  const session = sessions.get(guest)
  if (session !== undefined) return session.reserveSlots(count)
  const table = functionTable(guest)
  if (table === undefined) throw new Error('the program exports no function table')
  return table.grow(count)
}
