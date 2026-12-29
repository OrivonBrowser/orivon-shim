// `dlopen` in a program linked statically. Its libraries are those of any program (built `-shared`, position independent), linked in
// each thread by the linker that programs built to load libraries have (dynamic/linker.ts), and kept level with the other threads' by
// the record the program's table has already (closure-record.ts). What differs is the program: it is in place, at the addresses it was
// linked for, and gives libraries what it exports and what its list of names holds.
//
// The list is for a program that gives thousands of names: an engine makes an object for each export in every thread, and a list costs
// a thread nothing until it opens a library. The program exports a datum `__orivon_symbols`:
//   struct { unsigned functions, data; struct { const char *name; const void *address; } entries[]; }
// `functions` entries that are functions, then `data` that are not, each part sorted by name as `strcmp` has it. An
// address of 0 is a name that the program was linked without.

import type { Link } from '../link.js'
import { sessionOf } from '../dynamic/index.js'
import { Session } from '../dynamic/session.js'
import type { Guest } from '../types.js'
import { closureRecordOf } from './closure-record.js'
import { signaturesOf, stackPointerOf, tableOf } from './functions.js'
import { staticSlotOf } from './static-symbols.js'

const LIST = '__orivon_symbols'
const HEADER = 8
const ENTRY = 8
const encoder = new TextEncoder()

/**
 * Variables that each thread has its own of, which a list written when the program was linked cannot place: the C library's functions
 * that say where the calling thread's lies. C reaches them through those; Rust's standard library names the variable.
 */
const PLACES: Readonly<Record<string, string>> = { errno: '__errno_location', h_errno: '__h_errno_location' }

/** What the thread's instance must export for a library's code to run beside the program's, and the linker's flags for it. */
export const NEEDS = 'this program is linked statically, and not so that it can load a library: it exports no table, stack pointer or __tls_base'

type Entries = (name: string) => { readonly kind: 'function' | 'data', readonly address: number } | undefined

/** Looks a name up in the program's list; undefined where it has none. */
function entriesOf (guest: Guest): Entries | undefined {
  const list = guest.instance.exports[LIST]
  if (!(list instanceof guest.wasm.Global)) return undefined
  const start = Number(list.value) >>> 0
  const { memory } = guest
  const [functions, data] = [memory.readU32(start), memory.readU32(start + 4)]
  /** Below, equal to or above zero, as `strcmp(name, the entry's)`. */
  const compare = (name: Uint8Array, entry: number): number => {
    const at = memory.readU32(start + HEADER + entry * ENTRY)
    const there = memory.bytes(at, name.length + 1)
    for (let index = 0; index < name.length; index++) {
      const difference = (name[index] as number) - (there[index] as number)
      if (difference !== 0) return difference
    }
    return -(there[name.length] as number)
  }
  const search = (name: Uint8Array, first: number, count: number): number | undefined => {
    let [low, high] = [first, first + count - 1]
    while (low <= high) {
      const middle = (low + high) >>> 1
      const order = compare(name, middle)
      if (order === 0) return memory.readU32(start + HEADER + middle * ENTRY + 4)
      if (order < 0) high = middle - 1
      else low = middle + 1
    }
    return undefined
  }
  return (text) => {
    const name = encoder.encode(text)
    const slot = search(name, 0, functions)
    if (slot !== undefined) return slot === 0 ? undefined : { kind: 'function', address: slot }
    const address = search(name, functions, data) ?? 0
    return address === 0 ? undefined : { kind: 'data', address }
  }
}

const lists = new WeakMap<Guest, Entries>()

function listOf (guest: Guest): Entries {
  let list = lists.get(guest)
  if (list === undefined) lists.set(guest, list = entriesOf(guest) ?? (() => undefined))
  return list
}

/** The address of a name of the program's list: a function's slot, or where a datum lies. */
export const listedSymbol = (guest: Guest, name: string): number | undefined => listOf(guest)(name)?.address

const sessions = new WeakMap<Guest, Session>()

/** The libraries of this thread, whichever way the program is linked: undefined for a static one that opened none. */
export const librariesOf = (guest: Guest): Session | undefined => sessionOf(guest) ?? sessions.get(guest)

/** The session of a program linked statically, made where there is none yet; undefined where the program is not linked for it. */
function openStatic (guest: Guest, link: Link): Session | undefined {
  const known = sessions.get(guest)
  if (known !== undefined) return known
  const [table, stackPointer] = [tableOf(guest), stackPointerOf(guest)]
  const { exports } = guest.instance
  if (guest.run.info.dynamic !== undefined || table === undefined || stackPointer === undefined || !(exports.__tls_base instanceof guest.wasm.Global)) return undefined
  const record = closureRecordOf(guest)
  const listed = listOf(guest)
  /** The slot of each function the list gave, which its pointers in the program name. */
  const slots = new Map<Function, number>()
  /** What the program exports. Of any other function no slot of the program's is looked for: that reads all of its table. */
  const exported = new Set<unknown>(Object.values(exports))
  const slotOf = (fn: Function): number | undefined => slots.get(fn) ?? (exported.has(fn) ? staticSlotOf(guest, fn) : undefined)
  /** Where this thread's variable of that name lies. */
  const place = (name: string): WebAssembly.Global | undefined => {
    const asked = Object.hasOwn(PLACES, name) ? listed(PLACES[name] as string) : undefined
    const where = asked === undefined ? undefined : table.get(asked.address) as (() => number) | null
    return typeof where === 'function' ? new guest.wasm.Global({ value: 'i32' }, where() | 0) : undefined
  }
  const session = new Session(guest, link, {
    main: {
      instance: guest.instance,
      table,
      stackPointer,
      tags: { __cpp_exception: exports.__cpp_exception, __c_longjmp: exports.__c_longjmp },
      named: (name) => {
        const own = exports[name]
        // A name that only the toolchain gave the program is not one a library asks for.
        if (own !== undefined) return own
        const found = listed(name)
        if (found === undefined) return place(name)
        if (found.kind === 'data') return new guest.wasm.Global({ value: 'i32' }, found.address | 0)
        const fn = table.get(found.address) as Function | null
        if (fn !== null) slots.set(fn, found.address)
        return fn ?? undefined
      },
      slotOf,
      typeOf: (fn) => {
        const signatures = signaturesOf(guest)
        const known = signatures.known(fn)
        if (known !== undefined) return known
        const slot = slotOf(fn)
        const found = slot === undefined ? undefined : signatures.of(slot)
        return found?.state === 'found' ? found.type : undefined
      }
    },
    locked: (work) => record.locked(() => {
      record.reach(Infinity)
      return work()
    }),
    entry: (name, ...args) => record.entry(name, ...args),
    did: () => { record.did() }
  })
  sessions.set(guest, session)
  return session
}

/**
 * Before the record is read: what other threads opened is loaded here too. A thread that starts has libraries in place before it runs
 * anything of the program, whose first function may be one of theirs, so the stack and the thread-local storage that the program gave it
 * are set now: a library's own storage is asked of the program's `malloc`.
 */
export function readyForLibraries (guest: Guest, link: Link): void {
  if (!guest.run.info.imports.some((entry) => entry.kind === 'function' && entry.name === 'dlopen')) return
  const { entry } = guest.run
  guest.libraries = () => openStatic(guest, link)
  guest.onLibrary = (change) => { openStatic(guest, link)?.repeat(change) }
  if (entry.kind !== 'thread' || !guest.run.record.some((change) => change.op === 'load')) return
  const [stack, tls] = [stackPointerOf(guest), guest.instance.exports.__tls_base as WebAssembly.Global | undefined]
  if (stack === undefined || tls === undefined) return
  stack.value = guest.memory.readU32(entry.start) | 0
  tls.value = guest.memory.readU32(entry.start + 4) | 0
}
