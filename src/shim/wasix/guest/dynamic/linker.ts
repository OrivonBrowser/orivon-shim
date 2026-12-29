// The dynamic linker of one thread: it instantiates a position-independent program and its libraries over the program's
// shared memory and the thread's own function table, resolves what each imports from the others (the tool conventions'
// dynamic linking: `env`, `GOT.mem` and `GOT.func`), and answers `dlsym`. Every thread runs the same steps in the same
// order (log.ts), so tables and addresses agree without sharing anything but the memory.

import { ORIVON, PREVIEW1, THREADS, WASIX } from '../../abi.js'
import { NULL_PAGE } from '../asyncify.js'
import { armCasts } from '../casts.js'
import { ARENA_IMPORT } from '../../arena/layout.js'
import { dataOf, growMemory, STACK_SIZE } from '../../memory-size.js'
import type { FunctionType, ImportInfo, ModuleInfo } from '../../module-info.js'
import { isInvoke } from '../exceptions.js'
import type { Link } from '../link.js'
import { byName } from '../names.js'
import { isScalar, lateBound } from '../trampoline.js'
import { MAIN_HANDLE } from './log.js'
import { ModuleSymbols, sameType, Symbol as Flags } from './module-symbols.js'
import { HEADER_NAMES } from './header-names.js'

const PAGE = 65536
/** The modules whose functions the host has. */
const HOST: ReadonlySet<string> = new Set([PREVIEW1, WASIX, THREADS, ORIVON])

export class LinkError extends Error {}

export interface LibrarySource {
  readonly handle: number
  readonly path: string
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  readonly preload?: boolean | undefined
}

/** Where a library was put; the loading thread chooses, every other one is told. */
export interface Placement {
  readonly memoryBase: number
  readonly tableBase: number
}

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

/** What a group of libraries leaves to do once every thread may see where they are. */
export interface Linked {
  readonly placements: readonly Placement[]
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
  readonly missing: (name: string) => never
  /** Calls a library's constructors, which may unwind the stack (`setjmp`) and so be called again. */
  readonly construct: (fn: () => void) => void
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
  readonly #missing: (name: string) => never
  readonly #construct: (fn: () => void) => void
  readonly #placed: (() => void) | undefined
  /** Set while a copied program loads what it had: where each module's thread-local storage already is, by handle. */
  resumed: ReadonlyMap<number, number> | undefined
  readonly #main: { readonly module: WebAssembly.Module, readonly symbols: ModuleSymbols }
  readonly #loaded = new Map<number, Loaded>()
  /** The names of the libraries each one was linked with, from before it is among the loaded. */
  readonly #needed = new Map<number, readonly string[]>()
  readonly #slots = new Map<Callable, number>()
  /** Fills the cell of each import that had no definition yet; true once it has. */
  #late: Array<() => boolean> = []
  readonly #preloads: number[] = []
  readonly #memoryBase: number
  readonly #stackLow: number
  readonly #stackHigh: number
  readonly #heapBase: number
  readonly #stackPointer: WebAssembly.Global
  readonly #tags: Readonly<Record<string, object>>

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
      this.#loaded.set(MAIN_HANDLE, { handle: MAIN_HANDLE, path: '', symbols: this.#main.symbols, instance: main.instance, memoryBase: 0, tableBase: 1, tlsBase: undefined })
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
  anyExport (name: string): unknown { return this.#find(name)?.value }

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
   * The module `dlsym(RTLD_NEXT, name)` looks in, asked by `handle`: the first placed after it that exports the name,
   * else the program, which is where the C library is.
   */
  after (handle: number, name: string): number | undefined {
    const handles = [...this.#loaded.keys()]
    // Each module by itself: the program's handle would else answer with what the asking library exports.
    const renamed = HEADER_NAMES.get(name)
    const has = (module: number): boolean => this.#find(name, module) !== undefined || (renamed !== undefined && this.#find(renamed, module) !== undefined)
    return [...handles.slice(handles.indexOf(handle) + 1), MAIN_HANDLE].find((next) => next !== handle && has(next)) ??
      (has(MAIN_HANDLE) ? MAIN_HANDLE : undefined)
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

  /** Room for a memory of `size` bytes, or table slots, at the end of the memory and the table. */
  #place (info: ModuleInfo): Placement {
    const dynamic = info.dynamic as NonNullable<ModuleInfo['dynamic']>
    let memoryBase = 0
    if (dynamic.memorySize > 0) {
      try {
        memoryBase = growMemory(this.#memory, Math.ceil(dynamic.memorySize / PAGE), this.#main.symbols.info.sizePage) * PAGE
      } catch (error) {
        throw error instanceof RangeError ? new LinkError('Cannot allocate memory') : error
      }
    }
    return { memoryBase, tableBase: this.#placeSlots(dynamic.tableSize, 2 ** dynamic.tableAlignment) }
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
    this.#more(base + count - this.table.length)
    return base
  }

  /** Takes `count` table slots, the same in every thread that applies the same entries. */
  reserveSlots (count: number): number {
    // As the engine refuses it: whoever asks for slots answers that in its own words.
    return count === 0 ? 0 : this.table.grow(count)
  }

  /**
   * The main module and the libraries it needs, in the order given, then what they took from each other. The first thread
   * (`thread` undefined) places them, applies their relocations and runs their constructors; a thread it started is told
   * where they are and gets thread-local storage of its own.
   */
  start (needed: readonly LibrarySource[], placements: readonly Placement[] | undefined, thread: ThreadStart | undefined): Linked {
    if (this.#memory.buffer.byteLength < this.#heapBase) {
      this.#memory.grow(Math.ceil((this.#heapBase - this.#memory.buffer.byteLength) / PAGE))
    }
    const unresolved: Unresolved[] = []
    const stack = thread?.stack ?? this.#stackHigh
    this.#stackPointer.value = stack
    const instance = this.#instantiate(MAIN_HANDLE, this.#main.module, this.#main.symbols, { memoryBase: this.#memoryBase, tableBase: 1 }, unresolved)
    const main: Loaded = { handle: MAIN_HANDLE, path: '', symbols: this.#main.symbols, instance, memoryBase: this.#memoryBase, tableBase: 1, tlsBase: undefined }
    this.#loaded.set(MAIN_HANDLE, main)
    this.#placed?.()
    // Set before any library asks the main module to allocate its thread-local storage.
    if (thread !== undefined) {
      const kept = this.resumed?.get(MAIN_HANDLE)
      if (kept === undefined) setTls(instance, thread.tls)
      else this.#adoptTls(instance, kept)
    }
    return this.#finishGroup(needed, placements, unresolved, thread === undefined ? 'first' : 'thread', true)
  }

  /** Libraries opened while the program runs. The loading thread passes no placements; the others pass what it chose. */
  load (libraries: readonly LibrarySource[], placements: readonly Placement[] | undefined): Linked {
    const [length, before, late] = [this.table.length, new Set(this.#loaded.keys()), this.#late.length]
    try {
      return this.#finishGroup(libraries, placements, [], placements === undefined ? 'first' : 'thread', false)
    } catch (error) {
      // Nothing may resolve against a library that did not load, nor keep a table slot only this thread filled.
      for (const handle of [...this.#loaded.keys()]) if (!before.has(handle)) this.#loaded.delete(handle)
      for (const [fn, slot] of [...this.#slots]) if (slot >= length) this.#slots.delete(fn)
      this.#late.length = Math.min(this.#late.length, late)
      throw error
    }
  }

  #finishGroup (libraries: readonly LibrarySource[], placements: readonly Placement[] | undefined, unresolved: Unresolved[], role: 'first' | 'thread', initial: boolean): Linked {
    const placed: Placement[] = []
    const fresh: Loaded[] = []
    libraries.forEach((library, index) => {
      const symbols = new ModuleSymbols(library.info)
      const given = placements?.[index]
      const placement = given ?? this.#place(library.info)
      // A thread that is told the places grows its table as the loading thread did, so that both agree.
      if (given !== undefined) this.#grow(given.tableBase + (library.info.dynamic?.tableSize ?? 0))
      placed.push(placement)
      const instance = this.#instantiate(library.handle, library.module, symbols, placement, unresolved)
      const entry: Loaded = { handle: library.handle, path: library.path, symbols, instance, memoryBase: placement.memoryBase, tableBase: placement.tableBase, tlsBase: undefined }
      this.#loaded.set(library.handle, entry)
      this.#placed?.()
      if (library.preload === true) this.#preloads.push(library.handle)
      fresh.push(entry)
      const kept = this.resumed?.get(library.handle)
      // A copy's storage is in its memory already, written to by the program: it is taken over, not made again.
      if (kept !== undefined) this.#adoptTls(instance, kept)
      entry.tlsBase = kept ?? (role === 'thread' ? this.#initTls(instance) : this.#tlsOf(instance))
    })

    this.#resolve(unresolved)
    // What a library imports from one loaded after it is there now.
    this.#late = this.#late.filter((fill) => !fill())

    if (role === 'first') {
      const instances = [...(initial ? [this.mainInstance] : []), ...fresh.map((entry) => entry.instance)]
      for (const instance of instances) {
        call(instance, '__wasm_apply_data_relocs')
        call(instance, '__wasm_apply_tls_relocs')
      }
    }
    return {
      placements: placed,
      initialize: () => {
        if (role !== 'first') return
        for (const entry of fresh) this.#construct(() => { call(entry.instance, '__wasm_call_ctors') })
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
    return init === undefined ? this.#tlsOf(instance) : init() >>> 0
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
    this.#needed.set(handle, symbols.info.dynamic?.needed ?? [])
    const imports = byName<Record<string, unknown>>()
    for (const entry of symbols.info.imports) {
      const from = imports[entry.module] ??= byName()
      from[entry.name] = this.#importOf(handle, entry, symbols, placement, unresolved)
    }
    const instance = new this.#wasm.Instance(module, imports as WebAssembly.Imports)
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

  /** The export of a loaded module with that name, the main module first. */
  #find (name: string, only?: number): { readonly from: Loaded, readonly value: unknown } | undefined {
    // What LD_PRELOAD named answers before the program, whose C library it is there to replace.
    for (const from of only === undefined ? [...this.#preloads.flatMap((handle) => this.#loaded.get(handle) ?? []), ...this.#loaded.values()] : [this.#need(only)]) {
      const value = from.handle === MAIN_HANDLE && this.#static !== undefined ? this.#static.named(name) : (from.instance.exports as Record<string, unknown>)[name]
      if (value !== undefined) return { from, value }
    }
    return undefined
  }

  /**
   * What the import `name` of a library is answered with: as `#find`, but for what others opened without RTLD_GLOBAL. Two libraries
   * may each have a function of one name, and each means its own.
   */
  #seenBy (handle: number, name: string): { readonly from: Loaded, readonly value: unknown } | undefined {
    const found = this.#find(name)
    if (found === undefined || !this.#local.has(found.from.handle)) return found
    const own = new Set<number>()
    const add = (handle: number): void => {
      if (own.has(handle)) return
      own.add(handle)
      const needed = this.#needed.get(handle) ?? []
      for (const other of this.#loaded.values()) if (needed.some((name) => sameLibrary(name, other.path))) add(other.handle)
    }
    add(handle)
    for (const other of this.#loaded.keys()) {
      const value = !this.#local.has(other) || own.has(other) ? this.#find(name, other) : undefined
      if (value !== undefined) return value
    }
    return undefined
  }

  #need (handle: number): Loaded {
    const found = this.#loaded.get(handle)
    if (found === undefined) throw new LinkError('Invalid module handle')
    return found
  }

  #function (handle: number, entry: ImportInfo, symbols: ModuleSymbols): Callable {
    const wanted = symbols.typeOfImport(entry) as FunctionType
    const lookup = (): Callable | undefined => {
      const found = this.#seenBy(handle, entry.name)
      if (found === undefined) return undefined
      const type = found.from.handle === MAIN_HANDLE && typeof found.value === 'function' && this.#static !== undefined ? this.#static.typeOf(found.value) : found.from.symbols.functionType(entry.name)
      if (typeof found.value !== 'function' || type === undefined || !sameType(type, wanted)) {
        throw new LinkError(`the import env.${entry.name} has another type than the export that answers it`)
      }
      return found.value as Callable
    }
    const now = lookup()
    if (now !== undefined) return now
    // Needed libraries are instantiated after the module that needs them, and a library may import what loads after
    // it: the name is looked up once the group is in place, and else when the function is first called.
    if (isScalar(wanted)) {
      const cell = new this.#wasm.Table({ element: 'anyfunc', initial: 1 })
      const fill = (): boolean => {
        const found = lookup()
        if (found !== undefined) cell.set(0, found as unknown as null)
        return found !== undefined
      }
      this.#late.push(fill)
      return lateBound(this.#wasm, wanted, cell, () => { if (!fill()) this.#missing(entry.name) }) as Callable
    }
    let resolved: Callable | undefined
    return (...args: unknown[]) => {
      resolved ??= lookup()
      if (resolved === undefined) return this.#missing(entry.name)
      return resolved(...args)
    }
  }

  #slotOf (fn: Callable): number | undefined {
    let index = this.#slots.get(fn)
    if (index === undefined && (index = this.#static?.slotOf(fn)) !== undefined) this.#slots.set(fn, index)
    return index
  }

  /** The table slot of a function: one for each, in every module that takes its address. */
  #slot (fn: Callable): number {
    let index = this.#slotOf(fn)
    if (index === undefined) {
      index = this.table.length
      this.#more(1, fn)
      this.#slots.set(fn, index)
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
        global.value = this.#slot(found.value as Callable)
      } else {
        if (typeof found.value !== 'object') throw new LinkError(`${name} is not data`)
        global.value = this.#address(found.from, name, found.value as WebAssembly.Global)
      }
    }
  }

  /** Libraries opened without RTLD_GLOBAL. */
  readonly #local = new Set<number>()

  hide (handle: number): void {
    this.#local.add(handle)
  }

  show (handle: number): void {
    this.#local.delete(handle)
  }

  /** As `#find` for `dlsym`: the program's handle answers for the program and every library open to all. */
  #asked (name: string, handle: number): { readonly from: Loaded, readonly value: unknown } | undefined {
    const found = this.#find(name, handle === 0 ? undefined : handle)
    if (found !== undefined || handle !== MAIN_HANDLE) return found
    const open = [...this.#loaded.keys()].find((other) => !this.#local.has(other) && this.#find(name, other) !== undefined)
    return open === undefined ? undefined : this.#find(name, open)
  }

  /** The name the linker gave `name`: the compiler renames `main` after its parameters, the headers some functions. */
  #linkedName (handle: number, name: string): string {
    const module = handle === 0 ? undefined : handle
    const renamed = HEADER_NAMES.get(name)
    if (renamed !== undefined && this.#asked(renamed, handle) !== undefined) return renamed
    if (name !== 'main' || this.#find(name, module) !== undefined) return name
    return ['__main_argc_argv', '__main_void'].find((renamed) => this.#find(renamed, module) !== undefined) ?? name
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

  /** `dlsym`: a function's table slot, or the address of data, of this thread's copy when it is thread-local. */
  symbol (handle: number, asked: string): number {
    const name = this.#linkedName(handle, asked)
    const found = this.#asked(name, handle)
    if (found === undefined || (found.from.symbols.flags(name) & Flags.HIDDEN) !== 0) throw new LinkError(`symbol not found: ${name}`)
    if (typeof found.value === 'function') return this.#slot(found.value as Callable)
    if (typeof found.value !== 'object' || found.value === null) throw new LinkError(`${name} is neither a function nor data`)
    return this.#address(found.from, name, found.value as WebAssembly.Global)
  }
}

/** Whether the library at `path` is the one another module needs as `name`: `x.so` may be there as `x.wasm`. */
function sameLibrary (name: string, path: string): boolean {
  const last = (of: string): string => of.slice(of.lastIndexOf('/') + 1).replace(/\.wasm$/, '.so')
  return last(name) === last(path)
}

function setTls (instance: WebAssembly.Instance, base: number): void {
  const tls = instance.exports.__tls_base
  if (tls !== undefined) (tls as WebAssembly.Global).value = base
}

function call (instance: WebAssembly.Instance, name: string): void {
  const fn = instance.exports[name]
  if (typeof fn === 'function') (fn as () => void)()
}
