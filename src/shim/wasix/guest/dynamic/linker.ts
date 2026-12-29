// The dynamic linker of one thread: it instantiates a position-independent program and its libraries over the program's
// shared memory and the thread's own function table, resolves what each imports from the others (the tool conventions'
// dynamic linking: `env`, `GOT.mem` and `GOT.func`), and answers `dlsym`. Every thread runs the same steps in the same
// order (log.ts), so tables and addresses agree without sharing anything but the memory.

import { ORIVON, PREVIEW1, THREADS, WASIX } from '../../abi.js'
import { NULL_PAGE } from '../asyncify.js'
import { armCasts, convertedCall, disarmCasts } from '../casts.js'
import { ARENA_IMPORT } from '../../arena/layout.js'
import { dataOf, growMemory, STACK_SIZE } from '../../memory-size.js'
import { withNames } from '../../export-table.js'
import { BY_NAME, type FunctionType, goesByName, type ImportInfo, type ModuleInfo } from '../../module-info.js'
import { INTERPOSED } from '../../interposed.js'
import { isInvoke } from '../exceptions.js'
import type { Link } from '../link.js'
import { byName } from '../names.js'
import { isScalar, lateBound } from '../trampoline.js'
import { type LoadPlan, MAIN_HANDLE, type Placed, type Planned, type TakenSlot } from './log.js'
import { Ranges } from './ranges.js'
import { type Opened, Scopes } from './scopes.js'
import { ModuleSymbols, sameType, Symbol as Flags } from './module-symbols.js'
import { HEADER_NAMES } from './header-names.js'

const PAGE = 65536
/** The modules whose functions the host has. */
const HOST: ReadonlySet<string> = new Set([PREVIEW1, WASIX, THREADS, ORIVON])

export class LinkError extends Error {}

export interface LibrarySource {
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
}

/** A library to load, where it goes, and what its module is. */
export type Loading<T = Planned | Placed> = T & LibrarySource

/** Where a library was put; the loading thread chooses, every other one is told. */
export interface Placement {
  readonly memoryBase: number
  readonly tableBase: number
}

/** What a thread loads: its own `dlopen`, for which it finds the places, or another's, which it repeats. */
export type Group = Opened & { readonly needs?: readonly number[] | undefined } & (
  | { readonly libraries: ReadonlyArray<Loading<Planned>>, readonly slots: LoadPlan['slots'], readonly tableEnd: number, readonly now?: boolean | undefined }
  | { readonly libraries: ReadonlyArray<Loading<Placed>>, readonly slots?: undefined }
)

/** A thread started by the program: its stack and thread-local storage, from the block its creator filled in. */
export interface ThreadStart {
  readonly stack: number
  readonly tls: number
}

interface Loaded {
  readonly handle: number
  readonly path: string
  readonly symbols: ModuleSymbols
  readonly instance: WebAssembly.Instance
  readonly memoryBase: number
  readonly tableBase: number
  tlsBase: number | undefined
  /** Whether that is of this thread's `malloc`. */
  tlsMade: boolean
}

/** A module as it sits in this thread: what a program may ask about it. */
export interface PlacedModule {
  readonly handle: number
  readonly path: string
  readonly memoryBase: number
  readonly memorySize: number
  readonly tableBase: number
  readonly tableSize: number
  /** This thread's copy of its thread-local storage. */
  readonly tlsBase: number | undefined
  readonly exports: WebAssembly.Exports
  readonly symbols: ModuleSymbols
}

interface Unresolved {
  readonly handle: number
  readonly module: ModuleSymbols
  readonly kind: 'GOT.mem' | 'GOT.func'
  readonly name: string
  readonly global: WebAssembly.Global
}

type Callable = (...args: unknown[]) => unknown
interface Found { readonly from: Loaded, readonly value: unknown }

const NO_TYPE: FunctionType = { parameters: ['ref'], results: ['ref'] }
/** Itanium C++ names of what a function declares static, and of the guards of those. */
const INLINE_STATIC = /^_Z(Z|GVZ)/

/** What a group of libraries leaves to do once every thread may see where they are. */
export interface Linked {
  /** Where each is, by handle. */
  readonly placed: ReadonlyArray<readonly [handle: number, memoryBase: number, tableBase: number]>
  /** The functions that were given slots. */
  readonly taken: readonly TakenSlot[]
  /** Runs the constructors, in the loading thread only. */
  initialize (): void
}

/**
 * A program linked statically that opens libraries: it is instantiated already, at the addresses it was linked for, and what a
 * library may use of it is found by `named`.
 */
export interface StaticMain {
  readonly instance: WebAssembly.Instance
  readonly table: WebAssembly.Table
  readonly stackPointer: WebAssembly.Global
  /** The program's own tags, where it exports them. */
  readonly tags: Readonly<Record<string, object | undefined>>
  /** What the program gives libraries under that name: a function, or a global that holds where a datum lies. */
  readonly named: (name: string) => unknown
  /** The slot the program's own pointers to that function name. */
  readonly slotOf: (fn: Function) => number | undefined
  readonly typeOf: (fn: Function) => FunctionType | undefined
}

export interface LinkerOptions {
  readonly main?: StaticMain | undefined
  readonly wasm: typeof WebAssembly
  readonly memory: WebAssembly.Memory
  /** The family's arena, where the program has it. */
  readonly arena?: WebAssembly.Memory | undefined
  /** What the program's and each library's imports of the host are answered with. */
  readonly link: Link
  /** Ends the program because a function it called has no definition anywhere. */
  readonly missing: (name: string, library: string | undefined) => never
  /** Calls a library's constructors, which may unwind the stack (`setjmp`) and so be called again. */
  readonly construct: (fn: () => void) => void
  /** Brings in what other threads opened, before a function is said to be missing. */
  readonly level?: () => void
  /** Called once a module is among the loaded ones. */
  readonly placed?: () => void
}

const align = (value: number, to: number): number => Math.ceil(value / to) * to

export class Linker {
  readonly table: WebAssembly.Table
  readonly #wasm: typeof WebAssembly
  readonly #memory: WebAssembly.Memory
  readonly #arena: WebAssembly.Memory | undefined
  readonly #link: Link
  readonly #missing: LinkerOptions['missing']
  readonly #construct: (fn: () => void) => void
  readonly #placed: (() => void) | undefined
  readonly #level: () => void
  /** Set while a copied program loads what it had: where each module's thread-local storage already is, by handle. */
  resumed: ReadonlyMap<number, number> | undefined
  readonly #main: { readonly module: WebAssembly.Module, readonly symbols: ModuleSymbols }
  readonly #loaded = new Map<number, Loaded>()
  readonly #scopes = new Scopes()
  /** The modules each one's names were found in: those stay as long as it does. */
  readonly #uses = new Map<number, Set<number>>()
  /** Slots that functions of modules yet to be loaded have, by module and export. */
  readonly #promised = new Map<number, TakenSlot[]>()
  /** What this thread found places for since `load` began, to tell the others. */
  #taken: TakenSlot[] = []
  /** The libraries of the group being loaded that are not in place yet. */
  readonly #coming = new Map<number, ModuleSymbols>()
  /** Slots free for the functions of the group being loaded. */
  #free: Ranges | undefined
  readonly #slots = new Map<Callable, number>()
  /** Fills the cell of each import that had no definition yet; true once it has. */
  #late: Array<{ readonly handle: number, readonly name: string, readonly fill: () => boolean }> = []
  readonly #memoryBase: number
  readonly #stackLow: number
  readonly #stackHigh: number
  readonly #heapBase: number
  readonly #stackPointer: WebAssembly.Global
  readonly #tags: Readonly<Record<string, object>>

  /** True while this thread puts in place what another did: that one compared the types, and they are nearly always right. */
  #repeats = false

  readonly #static: StaticMain | undefined
  /** How many slots a program linked statically had as its first library came. */
  readonly #staticSlots: number

  constructor (options: LinkerOptions, module: WebAssembly.Module, info: ModuleInfo) {
    this.#wasm = options.wasm
    this.#memory = options.memory
    this.#arena = options.arena
    this.#link = options.link
    this.#missing = options.missing
    this.#construct = options.construct
    this.#placed = options.placed
    this.#level = options.level ?? (() => {})
    this.#main = { module, symbols: new ModuleSymbols(info) }
    const main = this.#static = options.main
    this.#staticSlots = main === undefined ? 0 : main.table.length - 1
    const Tag = (options.wasm as unknown as { Tag: new (type: { parameters: string[] }) => object }).Tag
    const tag = (name: string): object => main?.tags[name] ?? new Tag({ parameters: ['i32'] })
    this.#tags = { __cpp_exception: tag('__cpp_exception'), __c_longjmp: tag('__c_longjmp') }

    if (main !== undefined) {
      this.#stackLow = this.#stackHigh = this.#memoryBase = this.#heapBase = 0
      this.table = main.table
      this.#stackPointer = main.stackPointer
      this.#loaded.set(MAIN_HANDLE, { handle: MAIN_HANDLE, path: '', symbols: this.#main.symbols, instance: main.instance, memoryBase: 0, tableBase: 1, tlsBase: undefined, tlsMade: false })
      this.#scopes.start([], [])
      return
    }
    const dynamic = info.dynamic
    if (dynamic === undefined) throw new LinkError('the program has no dylink.0 section')

    // The stack lies below the program's data, so that a recursion that goes too deep leaves the memory and traps. That
    // also starts the data past the slots a table can hold, so that the address of a function and of data differ.
    this.#stackLow = NULL_PAGE
    this.#stackHigh = STACK_SIZE
    const { memoryBase, heapBase } = dataOf(dynamic)
    this.#memoryBase = memoryBase
    this.#heapBase = heapBase

    const table = info.imports.find((entry) => entry.kind === 'table')
    const limits = table?.kind === 'table' ? table.limits : { minimum: 0, maximum: undefined }
    this.table = new options.wasm.Table({
      element: 'anyfunc',
      initial: Math.max(limits.minimum, dynamic.tableSize + 1),
      ...(limits.maximum === undefined ? {} : { maximum: limits.maximum })
    })
    this.#stackPointer = new options.wasm.Global({ value: 'i32', mutable: true }, 0)
  }

  get stackPointer (): WebAssembly.Global { return this.#stackPointer }

  /** The tag every module imports for C++ exceptions. */
  get cppTag (): object { return this.#tags.__cpp_exception as object }

  /** An export of a loaded module by name, the program first. */
  anyExport (name: string): unknown { return this.#find(name, [...this.#scopes.global, ...this.#loaded.keys()])?.value }

  /** The lowest byte of the first thread's stack. */
  get stackLow (): number { return this.#stackLow }

  /** Where each module's thread-local storage is in this thread, by handle: what a copy of the program takes over. */
  tlsBases (): Array<[number, number]> {
    return this.modules().flatMap(({ handle, tlsBase }): Array<[number, number]> => tlsBase === undefined ? [] : [[handle, tlsBase]])
  }

  /** Every module in this thread, in the order they were placed: the program first. */
  modules (): PlacedModule[] {
    return [...this.#loaded.values()].map((from) => ({
      handle: from.handle,
      path: from.path,
      memoryBase: from.memoryBase,
      memorySize: from.symbols.info.dynamic?.memorySize ?? 0,
      tableBase: from.tableBase,
      tableSize: from.symbols.info.dynamic?.tableSize ?? this.#staticSlots,
      tlsBase: from.tlsBase ?? (from.handle === MAIN_HANDLE ? this.#tlsOf(from.instance) : undefined),
      exports: from.instance.exports,
      symbols: from.symbols
    }))
  }

  /** Table slots taken at run time for functions of `handle`: not part of the run its elements fill. */
  slotsOf (handle: number): number[] {
    const own = new Set<unknown>(Object.values(this.#need(handle).instance.exports))
    const { tableBase, symbols } = this.#need(handle)
    const end = tableBase + (symbols.info.dynamic?.tableSize ?? 0)
    return [...this.#slots].filter(([fn, slot]) => own.has(fn) && (slot < tableBase || slot >= end)).map(([, slot]) => slot).sort((a, b) => a - b)
  }

  /**
   * The module `dlsym(RTLD_NEXT, name)` looks in, asked by `handle`: the first after it, where its own names are looked for, that
   * exports the name, else the program, which is where the C library is.
   */
  after (handle: number, name: string): number | undefined {
    const order = this.#scopes.order(handle)
    const renamed = HEADER_NAMES.get(name)
    const has = (module: number): boolean => this.#exportOf(name, module) !== undefined || (renamed !== undefined && this.#exportOf(renamed, module) !== undefined)
    return [...order.slice(order.indexOf(handle) + 1), MAIN_HANDLE].find(has)
  }

  get mainInstance (): WebAssembly.Instance {
    return this.#need(MAIN_HANDLE).instance
  }

  /** An unused part of the memory to leave a message in: the bottom of the stack, which grows down from the top. */
  get scratch (): number {
    return this.#stackLow
  }

  has (handle: number): boolean {
    return handle !== MAIN_HANDLE && this.#loaded.has(handle)
  }

  /** Room for a library's data and table slots: where a closed one left it, else at the end of the memory and the table. */
  #place ({ info, memoryBase = 0, tableBase = 0 }: Loading<Planned>): Placement {
    const dynamic = info.dynamic as NonNullable<ModuleInfo['dynamic']>
    // What a closed library had there is still written there, and the module takes its own to be zero.
    if (memoryBase !== 0) new Uint8Array(this.#memory.buffer, memoryBase, Math.ceil(dynamic.memorySize / PAGE) * PAGE).fill(0)
    else if (dynamic.memorySize > 0) {
      const pages = Math.ceil(dynamic.memorySize / PAGE)
      try {
        memoryBase = growMemory(this.#memory, pages, this.#main.symbols.info.sizePage) * PAGE
      } catch (error) {
        throw error instanceof RangeError ? new LinkError('Cannot allocate memory') : error
      }
      this.#grown.memory.push([memoryBase, pages * PAGE])
    }
    if (tableBase === 0) tableBase = this.#placeSlots(dynamic.tableSize, 2 ** dynamic.tableAlignment)
    else this.#grow(tableBase + dynamic.tableSize)
    return { memoryBase, tableBase }
  }

  /** What `load` took at the ends of the memory and the table. */
  #grown: { memory: Array<[number, number]>, slots: Array<[number, number]> } = { memory: [], slots: [] }

  /** What a `load` that failed took, which nobody uses now. */
  given (): { readonly memory: ReadonlyArray<readonly [number, number]>, readonly slots: ReadonlyArray<readonly [number, number]> } {
    return this.#grown
  }

  /** So many more slots at the table's end. */
  #more (count: number, fn: Callable | null = null): void {
    try {
      this.table.grow(count, fn as unknown as null)
    } catch (error) {
      if (!(error instanceof RangeError) || error.message.includes('call stack')) throw error
      throw new LinkError('the function table of the program cannot grow: link it with --growable-table')
    }
  }

  #placeSlots (count: number, alignment: number): number {
    if (count === 0) return 0
    const base = align(this.table.length, alignment)
    this.#grown.slots.push([this.table.length, base + count - this.table.length])
    this.#more(base + count - this.table.length)
    return base
  }

  /** Takes `count` table slots at the end, the same in every thread that applies the same entries. */
  reserveSlots (count: number): number {
    // As the engine refuses it: whoever asks for slots answers that in its own words.
    return count === 0 ? 0 : this.table.grow(count)
  }

  /** Makes the table as long as another thread's is. */
  reach (length: number): void { this.#grow(length) }

  /**
   * The main module and the libraries it needs, in the order given, then what they took from each other. The first thread
   * (`thread` undefined) places them, applies their relocations and runs their constructors; a thread it started is told
   * where they are and gets thread-local storage of its own.
   */
  start (group: Group, thread: ThreadStart | undefined): Linked {
    if (this.#memory.buffer.byteLength < this.#heapBase) {
      this.#memory.grow(Math.ceil((this.#heapBase - this.#memory.buffer.byteLength) / PAGE))
    }
    this.#scopes.start(group.libraries, group.needs ?? [])
    const unresolved: Unresolved[] = []
    const stack = thread?.stack ?? this.#stackHigh
    this.#stackPointer.value = stack
    this.#repeats = thread !== undefined
    const instance = this.#instantiate(MAIN_HANDLE, this.#main.module, this.#main.symbols, { memoryBase: this.#memoryBase, tableBase: 1 }, unresolved)
    const main: Loaded = { handle: MAIN_HANDLE, path: '', symbols: this.#main.symbols, instance, memoryBase: this.#memoryBase, tableBase: 1, tlsBase: undefined, tlsMade: false }
    this.#loaded.set(MAIN_HANDLE, main)
    this.#placed?.()
    // Set before any library asks the main module to allocate its thread-local storage.
    if (thread !== undefined) {
      const kept = this.resumed?.get(MAIN_HANDLE)
      if (kept === undefined) setTls(instance, thread.tls)
      else this.#adoptTls(instance, kept)
    }
    this.#keepPromises(MAIN_HANDLE)
    return this.#finishGroup(group, unresolved, thread === undefined ? 'first' : 'thread', true)
  }

  /** Libraries opened while the program runs. */
  load (group: Group): Linked {
    const [before, late] = [new Set(this.#loaded.keys()), this.#late.length]
    this.#grown = { memory: [], slots: [] }
    this.#taken = []
    try {
      this.#scopes.add(group.libraries, group)
      if (group.slots !== undefined) {
        const end = this.table.length
        // Places another thread's table has and this one's does not are among the free ones.
        if (group.tableEnd > end) this.#grow(group.tableEnd)
        this.#free = new Ranges()
        for (const [first, count] of group.slots) this.#free.give(first, count)
        for (const { tableBase, info } of group.libraries) for (let slot = 0; tableBase !== undefined && slot < (info.dynamic?.tableSize ?? 0); slot++) this.#free.claim(tableBase + slot)
      }
      return this.#finishGroup(group, [], group.slots === undefined ? 'thread' : 'first', false)
    } catch (error) {
      // Nothing may resolve against a library that did not load, nor keep a table slot only this thread filled.
      this.#late.length = Math.min(this.#late.length, late)
      for (const [slot] of this.#taken) this.#clear(slot)
      this.#drop(new Set(group.libraries.map(({ handle }) => handle).filter((handle) => !before.has(handle))))
      throw error
    } finally {
      this.#free = undefined
      this.#coming.clear()
    }
  }

  /** The libraries in the order their constructors run. */
  #constructed: number[] = []

  /** What does not stay when only `roots` hold libraries, in the order to close it: the last constructed first. */
  unheld (roots: Iterable<number>): number[] {
    const kept = this.#scopes.kept(roots, (handle) => this.#uses.get(handle) ?? [])
    const at = (handle: number): number => this.#constructed.indexOf(handle)
    return [...this.#loaded.keys()].filter((handle) => !kept.has(handle)).sort((a, b) => at(b) - at(a))
  }

  /** Lets go of closed libraries: nothing of the program refers to them. */
  unload (handles: ReadonlySet<number>, free: (address: number) => void): void {
    const made = [...handles].flatMap((handle) => {
      const entry = this.#loaded.get(handle)
      return entry?.tlsMade === true && entry.tlsBase !== undefined ? [entry.tlsBase] : []
    })
    this.#drop(handles)
    for (const address of made) free(address)
  }

  #drop (handles: ReadonlySet<number>): void {
    const own = new Set<unknown>()
    for (const handle of handles) {
      this.#uses.delete(handle)
      this.#promised.delete(handle)
      const entry = this.#loaded.get(handle)
      if (entry === undefined) continue
      this.#loaded.delete(handle)
      for (const value of Object.values(entry.instance.exports)) if (typeof value === 'function') own.add(value)
      const { tableBase, symbols } = entry
      const end = Math.min(this.table.length, tableBase + (symbols.info.dynamic?.tableSize ?? 0))
      for (let slot = tableBase; slot < end; slot++) {
        own.add(this.table.get(slot))
        this.#clear(slot)
      }
      disarmCasts(entry.instance, this.table)
    }
    for (const [fn, slot] of [...this.#slots]) {
      if (!own.has(fn)) continue
      this.#slots.delete(fn)
      this.#clear(slot)
    }
    this.#late = this.#late.filter(({ handle }) => !handles.has(handle))
    this.#scopes.delete(handles)
    this.#constructed = this.#constructed.filter((handle) => !handles.has(handle))
  }

  #clear (slot: number): void {
    if (slot < this.table.length) this.table.set(slot, null)
  }

  /** Gives functions the slots another thread found for them; those of a library that is still to come wait for it. */
  functions (slots: readonly TakenSlot[]): void {
    for (const taken of slots) {
      const [slot, handle] = taken
      this.#grow(slot + 1)
      const waiting = this.#promised.get(handle)
      if (waiting === undefined) this.#promised.set(handle, [taken])
      else waiting.push(taken)
    }
    for (const handle of new Set(slots.map(([, handle]) => handle))) if (this.#loaded.has(handle)) this.#keepPromises(handle)
  }

  #keepPromises (handle: number): void {
    const from = this.#need(handle)
    for (const [slot, , index] of this.#promised.get(handle) ?? []) {
      const name = from.symbols.info.exports[index]?.name
      const fn = name === undefined ? undefined : this.#exportOf(name, handle) as Callable | undefined
      if (typeof fn !== 'function') continue
      this.table.set(slot, fn as unknown as null)
      this.#slots.set(fn, slot)
    }
    this.#promised.delete(handle)
  }

  #finishGroup (group: Group, unresolved: Unresolved[], role: 'first' | 'thread', initial: boolean): Linked {
    this.#repeats = role === 'thread'
    try {
      return this.#linkGroup(group, unresolved, role, initial)
    } finally { this.#repeats = false }
  }

  #linkGroup (group: Group, unresolved: Unresolved[], role: 'first' | 'thread', initial: boolean): Linked {
    const fresh: Loaded[] = []
    this.#coming.clear()
    for (const { handle, info } of group.libraries) this.#coming.set(handle, new ModuleSymbols(info))
    for (const library of group.libraries) {
      const symbols = this.#coming.get(library.handle) as ModuleSymbols
      const placement = role === 'first' ? this.#place(library) : library as Loading<Placed>
      // A thread that is told the places grows its table as the loading thread did, so that both agree.
      if (role === 'thread') this.#grow(placement.tableBase + (library.info.dynamic?.tableSize ?? 0))
      const instance = this.#instantiate(library.handle, library.module, symbols, placement, unresolved)
      const entry: Loaded = { handle: library.handle, path: library.path, symbols, instance, memoryBase: placement.memoryBase, tableBase: placement.tableBase, tlsBase: undefined, tlsMade: false }
      this.#loaded.set(library.handle, entry)
      this.#coming.delete(library.handle)
      this.#keepPromises(library.handle)
      this.#placed?.()
      fresh.push(entry)
      const kept = this.resumed?.get(library.handle)
      // A copy's storage is in its memory already, written to by the program: it is taken over, not made again.
      if (kept !== undefined) this.#adoptTls(instance, kept)
      entry.tlsBase = kept ?? (role === 'thread' ? this.#initTls(instance) : this.#tlsOf(instance))
      entry.tlsMade = kept === undefined && role === 'thread' && hasTls(instance) && instance.exports.__wasix_init_tls !== undefined
    }

    for (const entry of fresh) this.#interpose(entry)
    this.#resolve(unresolved)
    // What a library imports from one loaded after it is there now.
    this.#late = this.#late.filter(({ fill }) => !fill())
    if (group.slots !== undefined && group.now === true && this.#static === undefined) this.#refuseMissing(new Set(fresh.map(({ handle }) => handle)))

    if (role === 'first') {
      const instances = [...(initial ? [this.mainInstance] : []), ...fresh.map((entry) => entry.instance)]
      for (const instance of instances) {
        call(instance, '__wasm_apply_data_relocs')
        call(instance, '__wasm_apply_tls_relocs')
      }
    }
    const order = this.#scopes.constructed(group.root).filter((handle) => handle !== MAIN_HANDLE && fresh.some((entry) => entry.handle === handle))
    this.#constructed.push(...order)
    return {
      placed: fresh.map(({ handle, memoryBase, tableBase }) => [handle, memoryBase, tableBase] as const),
      taken: this.#taken,
      initialize: () => {
        if (role !== 'first') return
        for (const handle of order) this.#construct(() => { call(this.#need(handle).instance, '__wasm_call_ctors') })
        if (initial) this.#construct(() => { call(this.mainInstance, '_initialize') })
      }
    }
  }

  /**
   * Points a module at thread-local storage that already holds this thread's values. `__wasm_init_tls` also sets the
   * module's own addresses of its variables, and writes their first values, so what was there is put back over them.
   */
  #adoptTls (instance: WebAssembly.Instance, base: number): void {
    const init = instance.exports.__wasm_init_tls as ((base: number) => void) | undefined
    const size = instance.exports.__tls_size as WebAssembly.Global | undefined
    if (init === undefined || size === undefined) { setTls(instance, base); return }
    const bytes = new Uint8Array(this.#memory.buffer, base, Number(size.value))
    const values = bytes.slice()
    init(base)
    bytes.set(values)
  }

  #grow (length: number): void {
    if (this.table.length < length) this.#more(length - this.table.length)
  }

  #tlsOf (instance: WebAssembly.Instance): number | undefined {
    const value = instance.exports.__tls_base as WebAssembly.Global | undefined
    return value === undefined ? undefined : Number(value.value) >>> 0
  }

  /** A library's thread-local storage for a thread other than the one that loaded it. */
  #initTls (instance: WebAssembly.Instance): number | undefined {
    const init = instance.exports.__wasix_init_tls as (() => number) | undefined
    // It asks the program for memory, which one that has no such storage does not need.
    return init === undefined || !hasTls(instance) ? this.#tlsOf(instance) : init() >>> 0
  }

  /**
   * asyncify keeps one state and one saved stack for all the modules of a thread: the program exports them, and a library
   * imports them. A library without that code would be run through while the stack unwinds.
   */
  #checkSwitcher (module: WebAssembly.Module): void {
    const forks = (this.#need(MAIN_HANDLE).instance.exports as Record<string, unknown>).asyncify_get_state !== undefined
    const switches = this.#wasm.Module.exports(module).some((entry) => entry.name === 'asyncify_get_state')
    if (forks && !switches) throw new LinkError('the library was built without fork support, and the program has fork')
    if (!forks && switches) throw new LinkError('the library was built for a program with fork, and the program was not')
  }

  #instantiate (handle: number, module: WebAssembly.Module, symbols: ModuleSymbols, placement: Placement, unresolved: Unresolved[]): WebAssembly.Instance {
    if (handle !== MAIN_HANDLE) this.#checkSwitcher(module)
    const make = (): WebAssembly.Instance => {
      const imports = byName<Record<string, unknown>>()
      for (const entry of symbols.info.imports) {
        const from = imports[entry.module] ??= byName()
        from[entry.name] = this.#importOf(handle, entry, symbols, placement, unresolved)
      }
      return withNames(new this.#wasm.Instance(module, imports as WebAssembly.Imports), symbols.info)
    }
    const repeats = this.#repeats; const seen = unresolved.length; const late = this.#late.length
    let instance: WebAssembly.Instance
    try { instance = make() } catch (error) {
      // A thread that repeats does not compare types, and learns here that one has to be converted.
      if (!repeats || !(error instanceof this.#wasm.LinkError)) throw error
      unresolved.length = seen; this.#late.length = late; this.#repeats = false
      try { instance = make() } finally { this.#repeats = repeats }
    }
    armCasts(this.#wasm, module, instance, this.table)
    // What the module's own code takes the address of is in the table by now, and has that address for everyone.
    const count = symbols.info.dynamic?.tableSize ?? 0
    for (let slot = placement.tableBase; slot < placement.tableBase + count; slot++) {
      const fn = this.table.get(slot) as unknown as Callable | null
      if (fn !== null && !this.#slots.has(fn)) this.#slots.set(fn, slot)
    }
    return instance
  }

  #global (value: 'i32' | 'i64', mutable: boolean, initial: number): WebAssembly.Global {
    return new this.#wasm.Global({ value, mutable }, value === 'i64' ? BigInt(initial) as unknown as number : initial)
  }

  #importOf (handle: number, entry: ImportInfo, symbols: ModuleSymbols, placement: Placement, unresolved: Unresolved[]): unknown {
    const { module, name } = entry
    if (module === 'env') {
      if (entry.kind === 'memory') return name === ARENA_IMPORT.name ? this.#arena : this.#memory
      if (entry.kind === 'table') return this.table
      if (entry.kind === 'tag') return Object.hasOwn(this.#tags, name) ? this.#tags[name] : undefined
      if (name === '__stack_pointer') return this.#stackPointer
      if (name === '__asyncify_state' || name === '__asyncify_data') return (this.#need(MAIN_HANDLE).instance.exports as Record<string, unknown>)[name]
      if (entry.kind === 'global') {
        const value = name === '__memory_base' ? placement.memoryBase : name === '__table_base' ? placement.tableBase : undefined
        if (value === undefined) throw new LinkError(`the import env.${name} is not one this linker provides`)
        return this.#global(entry.value as 'i32', entry.mutable, value)
      }
      // A call something may be caught round (guest/exceptions.ts): no module exports these.
      if (isInvoke(module, name)) return this.#link(module, name, symbols.typeOfImport(entry) as FunctionType)
      return this.#function(handle, entry, symbols)
    }
    if (module !== 'GOT.mem' && module !== 'GOT.func') {
      // A header may give a function a module of its own (Node-API's is "napi"): it is the program's all the same.
      const own = entry.kind === 'function' && handle !== MAIN_HANDLE && !HOST.has(module) ? this.#seenBy(handle, name) : undefined
      return own === undefined ? this.#link(module, name) : this.#function(handle, entry, symbols)
    }
    if (entry.kind !== 'global') throw new LinkError(`the import ${module}.${name} is not a global`)
    const known: Record<string, number> = handle === MAIN_HANDLE ? { __stack_low: this.#stackLow, __stack_high: this.#stackHigh, __heap_base: this.#heapBase } : {}
    const global = this.#global(entry.value as 'i32', entry.mutable, Object.hasOwn(known, name) ? known[name] as number : 0)
    if (module === 'GOT.mem' && Object.hasOwn(known, name)) return global
    // A thread-local symbol's address depends on the storage this thread is about to allocate, so every
    // entry is filled in after the group of libraries is in place.
    unresolved.push({ handle, module: symbols, kind: module, name, global })
    return global
  }

  /**
   * RTLD_NOW: a library that calls a function nothing defines does not open. One of an earlier compiler was never refused for it,
   * nor one of a program linked statically, which has what it says it has.
   */
  #refuseMissing (fresh: ReadonlySet<number>): void {
    const missing = this.#late.find(({ handle, name }) => fresh.has(handle) && goesByName(this.#need(handle).symbols.info) && !this.#need(handle).symbols.isWeakImport('env', name))
    if (missing !== undefined) throw new LinkError(`undefined symbol: ${missing.name}`)
  }

  /** Fills the table through which a library calls the functions that others define too (interposed.ts). */
  #interpose ({ handle, symbols, instance }: Loaded): void {
    const table = instance.exports[INTERPOSED] as WebAssembly.Table | undefined
    symbols.info.interposed?.forEach((name, index) => {
      const own = instance.exports[name] as Callable
      const first = this.#seenBy(handle, name)
      const same = first !== undefined && typeof first.value === 'function' && sameType(this.#typeOf(first, name) ?? NO_TYPE, symbols.functionType(name) as FunctionType)
      table?.set(index, (same ? first.value : own) as unknown as null)
    })
  }

  #typeOf ({ from, value }: Found, name: string): FunctionType | undefined {
    return from.handle === MAIN_HANDLE && typeof value === 'function' && this.#static !== undefined ? this.#static.typeOf(value) : from.symbols.functionType(name)
  }

  #exportOf (name: string, handle: number): unknown {
    if (handle === MAIN_HANDLE && this.#static !== undefined) return this.#static.named(name)
    return (this.#loaded.get(handle)?.instance.exports as Record<string, unknown> | undefined)?.[name]
  }

  /** The first of these modules that exports the name. */
  #find (name: string, among: Iterable<number>): Found | undefined {
    for (const handle of among) {
      const value = this.#exportOf(name, handle)
      if (value !== undefined) return { from: this.#need(handle), value }
    }
    return undefined
  }

  /**
   * What the import `name` of a module is answered with. A variable of an inline function, and the guard of its first value, is one
   * for the whole program, whoever opened its libraries and how: GNU's compiler marks those so.
   */
  #seenBy (handle: number, name: string): Found | undefined {
    if (name === BY_NAME) return this.#find(name, [handle])
    const found = this.#find(name, INLINE_STATIC.test(name) ? this.#loaded.keys() : this.#scopes.order(handle))
    if (found !== undefined && found.from.handle !== handle) {
      const uses = this.#uses.get(handle)
      if (uses === undefined) this.#uses.set(handle, new Set([found.from.handle]))
      else uses.add(found.from.handle)
    }
    return found
  }

  /** Whether the first module that defines what `handle` imports is not in place yet: itself, or one of its group. */
  #comes (handle: number, name: string): boolean {
    for (const other of this.#scopes.order(handle)) {
      if (this.#coming.get(other)?.functionType(name) !== undefined) return true
      if (this.#exportOf(name, other) !== undefined) return false
    }
    return false
  }

  #need (handle: number): Loaded {
    const found = this.#loaded.get(handle)
    if (found === undefined) throw new LinkError('Invalid module handle')
    return found
  }

  #function (handle: number, entry: ImportInfo, symbols: ModuleSymbols): Callable {
    const wanted = symbols.typeOfImport(entry) as FunctionType
    const lookup = (trusted: boolean): Callable | undefined => {
      // One that is still to come defines it before those that are there.
      if (this.#coming.size > 0 && this.#comes(handle, entry.name)) return undefined
      const found = this.#seenBy(handle, entry.name)
      if (found === undefined) return undefined
      if (trusted && typeof found.value === 'function') return found.value as Callable
      const type = this.#typeOf(found, entry.name)
      if (typeof found.value !== 'function' || type === undefined) throw new LinkError(`the import env.${entry.name} is answered by what is no function`)
      if (sameType(type, wanted)) return found.value as Callable
      // The library declares the function otherwise than the one that defines it does: it runs, as on Linux.
      const fitted = convertedCall(this.#wasm, found.value, type, wanted)
      if (fitted === undefined) throw new LinkError(`the import env.${entry.name} has another type than the export that answers it, and no conversion makes one of the other`)
      return fitted as Callable
    }
    const missing = (): never => this.#missing(entry.name, goesByName(symbols.info) ? this.#loaded.get(handle)?.path : undefined)
    const now = lookup(this.#repeats)
    if (now !== undefined) return now
    // Needed libraries are instantiated after the module that needs them, and a library may import what loads after
    // it: the name is looked up once the group is in place, and else when the function is first called.
    if (isScalar(wanted)) {
      const cell = new this.#wasm.Table({ element: 'anyfunc', initial: 1 })
      const fill = (): boolean => {
        const found = lookup(false)
        if (found !== undefined) cell.set(0, found as unknown as null)
        return found !== undefined
      }
      this.#late.push({ handle, name: entry.name, fill })
      return lateBound(this.#wasm, wanted, cell, () => {
        if (fill()) return
        this.#level()
        if (!fill()) missing()
      }) as Callable
    }
    let resolved: Callable | undefined
    return (...args: unknown[]) => {
      resolved ??= lookup(false)
      if (resolved === undefined) {
        this.#level()
        resolved = lookup(false)
      }
      if (resolved === undefined) return missing()
      return resolved(...args)
    }
  }

  #slotOf (fn: Callable): number | undefined {
    let index = this.#slots.get(fn)
    if (index === undefined && (index = this.#static?.slotOf(fn)) !== undefined) this.#slots.set(fn, index)
    return index
  }

  /** The table slot of a function: one for each, in every module that takes its address. */
  #slot ({ from, value }: Found, name: string, place = this.#free?.take(1)): number {
    const fn = value as Callable
    let index = this.#slotOf(fn)
    if (index === undefined) {
      index = place ?? this.table.length
      if (place === undefined) this.#grown.slots.push([index, 1])
      this.#grow(index + 1)
      this.table.set(index, fn as unknown as null)
      this.#slots.set(fn, index)
      this.#taken.push([index, from.handle, from.symbols.info.exports.findIndex((entry) => entry.name === name)])
    }
    return index
  }

  #address (from: Loaded, name: string, value: WebAssembly.Global): number {
    const offset = Number(value.value) >>> 0
    if ((from.symbols.flags(name) & Flags.TLS) === 0) return (offset + from.memoryBase) >>> 0
    const tls = from.handle === MAIN_HANDLE ? this.#tlsOf(from.instance) : from.tlsBase
    if (tls === undefined) throw new LinkError(`${name} is thread-local and its module exports no __tls_base`)
    return (tls + offset) >>> 0
  }

  #resolve (unresolved: readonly Unresolved[]): void {
    for (const { handle, module, kind, name, global } of unresolved) {
      const found = this.#seenBy(handle, name)
      if (found === undefined) {
        if (module.isWeakImport(kind, name)) continue
        throw new LinkError(`undefined symbol: ${name}`)
      }
      if (kind === 'GOT.func') {
        if (typeof found.value !== 'function') throw new LinkError(`${name} is not a function`)
        global.value = this.#slot(found, name)
      } else {
        if (typeof found.value !== 'object') throw new LinkError(`${name} is not data`)
        global.value = this.#address(found.from, name, found.value as WebAssembly.Global)
      }
    }
  }

  /** A library opened without RTLD_GLOBAL is opened with it. */
  open (handle: number): void { this.#scopes.open(handle) }

  /** As `#find` for `dlsym`: a library's handle is it and all it needs, the program's (or 0) every one open to all. */
  #asked (name: string, handle: number): Found | undefined {
    return this.#find(name, handle === 0 || handle === MAIN_HANDLE ? this.#scopes.global : this.#scopes.group(this.#need(handle).handle))
  }

  /** The name the linker gave `name`: the compiler renames `main` after its parameters, the headers some functions. */
  #linkedName (handle: number, name: string): string {
    const renamed = HEADER_NAMES.get(name)
    if (renamed !== undefined && this.#asked(renamed, handle) !== undefined) return renamed
    if (name !== 'main' || this.#asked(name, handle) !== undefined) return name
    return ['__main_argc_argv', '__main_void'].find((renamed) => this.#asked(renamed, handle) !== undefined) ?? name
  }

  /** Whether `symbol` of `handle` (0: of any module) is one `dlsym` can give. */
  lookup (handle: number, asked: string): { readonly kind: 'function' | 'data' } | undefined {
    const name = this.#linkedName(handle, asked)
    const found = this.#asked(name, handle)
    if (found === undefined || (found.from.symbols.flags(name) & Flags.HIDDEN) !== 0) return undefined
    return { kind: typeof found.value === 'function' ? 'function' : 'data' }
  }

  /** Whether taking the address of this function would add a table slot, which every other thread then has to add. */
  needsSlot (handle: number, asked: string): boolean {
    const name = this.#linkedName(handle, asked)
    const found = this.#asked(name, handle)
    return typeof found?.value === 'function' && this.#slotOf(found.value as Callable) === undefined
  }

  /**
   * `dlsym`: a function's table slot, or the address of data, of this thread's copy when it is thread-local. A function without a
   * slot gets the free one at `place`, or a new one, and is told in `taken` for the other threads.
   */
  symbol (handle: number, asked: string, place?: number): { readonly address: number, readonly taken: readonly TakenSlot[] } {
    const name = this.#linkedName(handle, asked)
    const found = this.#asked(name, handle)
    if (found === undefined || (found.from.symbols.flags(name) & Flags.HIDDEN) !== 0) throw new LinkError(`symbol not found: ${name}`)
    if (typeof found.value === 'function') {
      this.#taken = []
      return { address: this.#slot(found, name, place), taken: this.#taken }
    }
    if (typeof found.value !== 'object' || found.value === null) throw new LinkError(`${name} is neither a function nor data`)
    return { address: this.#address(found.from, name, found.value as WebAssembly.Global), taken: [] }
  }
}

function hasTls (instance: WebAssembly.Instance): boolean {
  const size = instance.exports.__tls_size as WebAssembly.Global | undefined
  return size === undefined || Number(size.value) > 0
}

function setTls (instance: WebAssembly.Instance, base: number): void {
  const tls = instance.exports.__tls_base
  if (tls !== undefined) (tls as WebAssembly.Global).value = base
}

function call (instance: WebAssembly.Instance, name: string): void {
  const fn = instance.exports[name]
  if (typeof fn === 'function') (fn as () => void)()
}
