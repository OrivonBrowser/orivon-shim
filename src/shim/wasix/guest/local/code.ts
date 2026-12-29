// `orivon_32v1.code_slots`, `code_fill`, `code_install` and `code_keep`: WebAssembly a program writes while it runs, for
// one that compiles as it goes (the JIT of any language). It reserves table slots, which have one number in every thread,
// writes the bytes of a module, and each thread puts the module's functions into its own table when it first needs them.
// What a slot holds until then (`code_fill`) is the program's way to learn that this thread has yet to. `code_keep` makes
// what a compiler of C cannot declare, a table of one function type above all, for the modules that come after to import.
//
// Only `code_slots` asks the kernel, as making a closure does. The others touch the calling thread alone, take no signal
// and wait for nobody, so a program may call them inside a lock of its own.
//
// Answers are 0 or more, or minus an errno. A module that is refused is named in one console line.

import { addArena } from '../../arena/rewrite.js'
import { ARENA_IMPORT } from '../../arena/layout.js'
import { E } from '../../errno.js'
import { followMemoryGrowth } from '../../memory-bounds.js'
import { MalformedModule, Reader, readModuleInfo } from '../../module-info.js'
import { giveBack } from '../../shared-bytes.js'
import { FUNC_TYPE, SECTION } from '../../wasm-code.js'
import { forgetCasts } from '../casts.js'
import { direct } from '../direct.js'
import { byName } from '../names.js'
import { stackState } from '../reentry.js'
import { isScalar, type Signature, signatureKey } from '../trampoline.js'
import type { Guest, LocalFamily } from '../types.js'
import { closureRecordOf } from './closure-record.js'
import { reserveTableSlots, sessionOf } from '../dynamic/index.js'
import { signaturesOf, stackPointerOf, tableOf } from './functions.js'

/** The modules made code imports from: what it is given by number, and what the program or kept code exports, by name. */
const FROM = 'e'
const BY_NAME = 'x'
const ADDRESSES = 2 ** 32
/** An engine takes no module with more imports or exports. */
const MOST_FUNCTIONS = 1_000_000
/** The most different lines one thread prints: a program that goes wrong thousands of times says it a few. */
const MOST_LINES = 20

/** Why code is refused, in words that follow "was refused: ". */
class Refused extends Error {}

/**
 * The types of the exports "0" to "<count - 1>", read here because an engine tells no function's type. Undefined where one's
 * type names a reference, or cannot be told.
 */
function exportedTypes (bytes: Uint8Array, count: number): Array<Signature | undefined> {
  const found = new Array<Signature | undefined>(count).fill(undefined)
  const file = new Reader(bytes, 8, bytes.length)
  let types: Array<Signature | undefined> = []
  let known = true
  /** The type number of every function, imported ones first. */
  const functions: number[] = []
  while (file.at < file.end) {
    const id = file.byte()
    const size = file.unsigned()
    const end = file.at + size
    if (id === SECTION.TYPE) {
      const list = file.list(() => {
        // Of anything else (a group, a struct) the numbering is not followed: no type is known.
        known &&= file.byte() === FUNC_TYPE
        if (!known) return undefined
        const type = { parameters: file.list(() => file.value()), results: file.list(() => file.value()) }
        return isScalar(type) ? type : undefined
      })
      if (!known) return found
      types = list
    } else if (id === SECTION.IMPORT) {
      for (let left = file.unsigned(); left > 0; left--) {
        file.skipName()
        file.skipName()
        const kind = file.byte()
        if (kind === 0) functions.push(file.unsigned())
        else if (kind === 1) { file.value(); file.limits() } else if (kind === 2) file.limits()
        else if (kind === 3) { file.value(); file.byte() } else { file.byte(); file.unsigned() }
      }
    } else if (id === SECTION.FUNCTION) {
      for (let left = file.unsigned(); left > 0; left--) functions.push(file.unsigned())
    } else if (id === SECTION.EXPORT) {
      for (let left = file.unsigned(); left > 0; left--) {
        const name = file.name()
        const kind = file.byte()
        const index = file.unsigned()
        const number = Number(name)
        if (kind === 0 && number < count && String(number) === name) found[number] = types[functions[index] as number]
      }
      return found
    }
    file.at = end
  }
  return found
}

/** Puts what is there in `into`, and leaves out what is undefined. */
function given (into: Record<string, unknown>, from: object): Record<string, unknown> {
  for (const [name, value] of Object.entries(from)) if (value !== undefined) into[name] = value
  return into
}

const reachesMemory = (bytes: Uint8Array): boolean => readModuleInfo(bytes).imports.some((entry) => entry.kind === 'memory')

export const codeFunctions: LocalFamily = (guest: Guest) => {
  const told = new Set<string>()
  const warnOnce = (line: string): void => {
    if (told.has(line) || told.size > MOST_LINES) return
    told.add(line)
    console.warn(`orivon WASIX host: ${told.size > MOST_LINES ? 'more of this kind is not told' : line}`)
  }
  const say = (reason: string): void => { warnOnce(`code the program made was refused: ${reason}`) }

  /** `count` numbers of 32 bits, copied: another thread may be writing there. */
  const words = (at: number, count: number, what: string): number[] => {
    if (count < 0 || count > MOST_FUNCTIONS) throw new Refused(`${String(count)} ${what}`)
    const read = new Array<number>(count)
    // One by one: most lists are a few long, and a view of shared memory takes longer to make than they to read.
    const start = at >>> 0
    if (start + count * 4 > ADDRESSES) throw new RangeError('a list past the last address')
    for (let index = 0; index < count; index++) read[index] = guest.memory.readU32(start + index * 4)
    return read
  }

  /** Puts a function in a slot. True where the slot held one of another type, which the caches of calls may still say. */
  const put = (table: WebAssembly.Table, slot: number, fn: Function, type: Signature | undefined): boolean => {
    const signatures = signaturesOf(guest)
    const before = table.get(slot) as Function | null
    table.set(slot, fn)
    if (before === null || before === fn) return false
    const had = signatures.known(before)
    return had === undefined || type === undefined || (had !== type && signatureKey(had) !== signatureKey(type))
  }

  /** Table slots at one number in every thread, undefined where the table cannot grow by as many. */
  const reserved = (count: number): number | undefined => {
    if (tableOf(guest) === undefined) return undefined
    try {
      return sessionOf(guest) === undefined ? closureRecordOf(guest).reserve(count) : reserveTableSlots(guest, count)
    } catch (error) {
      if (!(error instanceof RangeError) || error.message.includes('call stack')) throw error
      return undefined
    }
  }

  /** Gives this thread's table the slots below `length` that were reserved: a thread has them once it uses them. */
  const reach = (length: number): boolean => {
    // Another thread may have reserved them a moment ago.
    if (length > (tableOf(guest)?.length ?? 0)) guest.level()
    return guest.run.info.dynamic === undefined && closureRecordOf(guest).reach(length)
  }

  const slots = (count: number): number => {
    guest.attend()
    if (count <= 0) return -E.INVAL
    const first = reserved(count)
    if (first !== undefined) return first
    warnOnce(`the program's function table cannot grow by ${String(count)}: a program that makes code is linked with --export-table and --growable-table`)
    return -E.NOTSUP
  }

  const fill = (first: number, count: number, from: number): number => {
    const table = tableOf(guest)
    if (table === undefined) return -E.NOTSUP
    const start = first >>> 0
    try {
      if (count >= 0) reach(start + count)
    } catch (error) {
      if (!(error instanceof RangeError) || error.message.includes('call stack')) throw error
      return -E.NOMEM
    }
    if (count < 0 || start + count > table.length) return -E.INVAL
    const found = signaturesOf(guest).of(from >>> 0)
    if (found.state === 'absent' || found.state === 'empty') return -E.INVAL
    const fn = found.state === 'found' ? found.fn : table.get(from >>> 0) as Function
    const type = found.state === 'found' ? found.type : undefined
    let stale = false
    for (let slot = start; slot < start + count; slot++) if (put(table, slot, fn, type)) stale = true
    if (stale) forgetCasts(table)
    return 0
  }

  let named: Record<string, unknown> | undefined
  /** What module "x" holds in this thread: what the program exports, under what kept code exports. */
  const names = (): Record<string, unknown> => {
    if (named !== undefined) return named
    // A name nobody exports is refused here, by its name: an import of a reference would take the undefined of a plain object.
    named = Object.create(new Proxy(Object.create(null) as object, {
      get: (_, name) => { throw new Refused(`it imports "${String(name)}" from "${BY_NAME}", which neither the program nor code it kept exports`) }
    })) as Record<string, unknown>
    // A program that loads libraries imports these itself.
    const own = { memory: guest.run.memory, __indirect_function_table: tableOf(guest), __stack_pointer: stackPointerOf(guest), __cpp_exception: guest.cppTag }
    return given(given(named, own), guest.instance.exports)
  }

  /** `code_install`'s and `code_keep`'s bytes, copied: an engine compiles nothing from shared memory. */
  const copied = (at: number, length: number): Uint8Array => {
    if (length < 0) throw new Refused(`${String(length)} bytes`)
    return guest.memory.bytes(at, length).slice()
  }

  /** What is answered where the memory a call names cannot be read. */
  const unread = (error: unknown): number => {
    if (error instanceof Refused) { say(error.message); return -E.INVAL }
    if (error instanceof RangeError) return -E.FAULT
    throw error
  }

  const instantiate = (bytes: Uint8Array, imports: Record<string, unknown>): WebAssembly.Exports => {
    const { arena } = guest.run
    // A program that shares memory with others reaches it at the addresses of the arena, and so may the code it makes.
    const own = arena === undefined || !reachesMemory(bytes) ? bytes : addArena(bytes)
    const followed = followMemoryGrowth(own, guest.run.info.sizePage) as Uint8Array<ArrayBuffer>
    const module = new guest.wasm.Module(followed)
    // The engine has a copy of its own. `bytes` is read once more below.
    if (followed !== bytes) giveBack(followed)
    // Asked for by a module that imports from it, and else never made: a program may export thousands of names.
    // Neither inherits anything: `constructor` of an ordinary object is a function of the page's, which made code would call.
    const from = { __proto__: null, [FROM]: imports, get [BY_NAME] () { return names() } } as unknown as Record<string, Record<string, unknown>>
    if (arena !== undefined) from[ARENA_IMPORT.module] = Object.assign(byName(), { [ARENA_IMPORT.name]: arena })
    guest.modules = (guest.modules ?? 1) + 1
    const state = stackState(guest)
    // A start function runs below this JavaScript frame, which no stack can be switched from: a switch there says so.
    state.inHandlers++
    try {
      return new guest.wasm.Instance(module, from as WebAssembly.Imports).exports
    } finally { state.inHandlers-- }
  }

  /** A module that writes to slots by itself, which nobody named, may mean some this thread has yet to get. */
  const instantiateIn = (bytes: Uint8Array, imports: Record<string, unknown>): WebAssembly.Exports => {
    try {
      return instantiate(bytes, imports)
    } catch (error) {
      if (!(error instanceof guest.wasm.RuntimeError) || !error.message.includes('table') || guest.left || !reach(Infinity)) throw error
      return instantiate(bytes, imports)
    }
  }

  const install = (at: number, length: number, importsAt: number, importCount: number, slotsAt: number, slotCount: number): number => {
    const table = tableOf(guest)
    if (table === undefined) return -E.NOTSUP
    let bytes: Uint8Array
    let from: number[]
    let into: number[]
    try {
      bytes = copied(at, length)
      from = words(importsAt, importCount, 'imports')
      into = words(slotsAt, slotCount, 'slots')
    } catch (error) {
      return unread(error)
    }
    try {
      reach(into.reduce((most, slot) => Math.max(most, slot + 1), 0))
      const imports = Object.assign(byName(), { m: guest.run.memory, t: table }) as Record<string, unknown>
      for (let index = 0; index < from.length; index++) {
        const slot = from[index] as number
        if (slot >= table.length || table.get(slot) === null) guest.level()
        const fn = slot < table.length ? table.get(slot) as Function | null : null
        if (fn === null) throw new Refused(`its import "${index}" is table slot ${slot}, which holds nothing in this thread`)
        imports[index] = fn
      }
      for (const slot of into) if (slot >= table.length) throw new Refused(`slot ${slot} is past the end of the table`)
      const made = instantiateIn(bytes, imports)
      // A module that puts its functions in tables itself, as it starts, asks for no slot.
      const types = into.length === 0 ? [] : exportedTypes(bytes, into.length)
      giveBack(bytes)
      if (into.length === 0) return 0
      // Looked at before any is put in the table: a refused module changes nothing.
      for (let index = 0; index < into.length; index++) {
        if (typeof made[index] !== 'function') throw new Refused(`it exports no function "${index}"`)
      }
      const signatures = signaturesOf(guest)
      let stale = false
      for (let index = 0; index < into.length; index++) {
        const fn = made[index] as Function
        const type = types[index]
        if (type !== undefined) signatures.note(fn, type)
        if (put(table, into[index] as number, fn, type)) stale = true
      }
      if (stale) forgetCasts(table)
      return 0
    } catch (error) {
      return failed(error)
    }
  }

  const keep = (at: number, length: number): number => {
    const table = tableOf(guest)
    if (table === undefined) return -E.NOTSUP
    let bytes: Uint8Array
    try { bytes = copied(at, length) } catch (error) { return unread(error) }
    try {
      given(names(), instantiateIn(bytes, Object.assign(byName(), { m: guest.run.memory, t: table })))
      giveBack(bytes)
      return 0
    } catch (error) {
      return failed(error)
    }
  }

  const failed = (error: unknown): number => {
    // The program ended in the module's start function, or something of the host's own failed there.
    if (guest.left || guest.failure !== undefined) throw error
    const { CompileError, LinkError, RuntimeError } = guest.wasm
    if (error instanceof RangeError) {
      if (error.message.includes('call stack')) return guest.abort(error)
      return -E.NOMEM
    }
    const refused = error instanceof Refused || error instanceof MalformedModule || error instanceof CompileError ||
      error instanceof LinkError || error instanceof RuntimeError || error instanceof TypeError
    // What its start function threw is the program's own, for whoever catches it.
    if (!refused) throw error
    say(error instanceof RuntimeError ? `it trapped as it started: ${error.message}` : error.message)
    return -E.INVAL
  }

  // None takes a signal, so no stack is ever unwound through them, and they answer their own errors.
  for (const answered of [fill, install, keep]) direct.add(answered)
  return { code_slots: slots, code_fill: fill, code_install: install, code_keep: keep }
}
