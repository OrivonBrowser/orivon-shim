// The dynamic linker of one thread: it instantiates a position-independent program and its libraries over the program's
// shared memory and the thread's own function table, resolves what each imports from the others (the tool conventions'
// dynamic linking: `env`, `GOT.mem` and `GOT.func`), and answers `dlsym`. Every thread runs the same steps in the same
// order (log.ts), so tables and addresses agree without sharing anything but the memory.

import type { FunctionType, ImportInfo, ModuleInfo } from '../../module-info.js'
import type { Link } from '../link.js'
import { isScalar, lateBound } from '../trampoline.js'
import { MAIN_HANDLE } from './log.js'
import { ModuleSymbols, sameType, Symbol as Flags } from './module-symbols.js'

const PAGE = 65536
/** The stack of a program that loads libraries, which the host places after its data: what Wasmer gives it. */
export const STACK_SIZE = 8 * 1024 * 1024

export class LinkError extends Error {}

export interface LibrarySource {
  readonly handle: number
  readonly path: string
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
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
  tlsBase: number | undefined
}

interface Unresolved {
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

export interface LinkerOptions {
  readonly wasm: typeof WebAssembly
  readonly memory: WebAssembly.Memory
  /** What the program's and each library's imports of the host are answered with. */
  readonly link: Link
  /** Ends the program because a function it called has no definition anywhere. */
  readonly missing: (name: string) => never
}

const align = (value: number, to: number): number => Math.ceil(value / to) * to

export class Linker {
  readonly table: WebAssembly.Table
  readonly #wasm: typeof WebAssembly
  readonly #memory: WebAssembly.Memory
  readonly #link: Link
  readonly #missing: (name: string) => never
  readonly #main: { readonly module: WebAssembly.Module, readonly symbols: ModuleSymbols }
  readonly #loaded = new Map<number, Loaded>()
  readonly #slots = new Map<Callable, number>()
  /** Fills the cell of each import that had no definition yet; true once it has. */
  #late: Array<() => boolean> = []
  readonly #memoryBase: number
  readonly #stackLow: number
  readonly #stackHigh: number
  readonly #stackPointer: WebAssembly.Global
  readonly #tags: Readonly<Record<string, object>>

  constructor (options: LinkerOptions, module: WebAssembly.Module, info: ModuleInfo) {
    const dynamic = info.dynamic
    if (dynamic === undefined) throw new LinkError('the program has no dylink.0 section')
    this.#wasm = options.wasm
    this.#memory = options.memory
    this.#link = options.link
    this.#missing = options.missing
    this.#main = { module, symbols: new ModuleSymbols(info) }

    this.#memoryBase = 2 ** dynamic.memoryAlignment
    this.#stackLow = align(this.#memoryBase + dynamic.memorySize, 1024)
    this.#stackHigh = this.#stackLow + STACK_SIZE

    const table = info.imports.find((entry) => entry.kind === 'table')
    const limits = table?.kind === 'table' ? table.limits : { minimum: 0, maximum: undefined }
    this.table = new options.wasm.Table({
      element: 'anyfunc',
      initial: Math.max(limits.minimum, dynamic.tableSize + 1),
      ...(limits.maximum === undefined ? {} : { maximum: limits.maximum })
    })
    this.#stackPointer = new options.wasm.Global({ value: 'i32', mutable: true }, 0)
    const Tag = (options.wasm as unknown as { Tag: new (type: { parameters: string[] }) => object }).Tag
    this.#tags = { __cpp_exception: new Tag({ parameters: ['i32'] }), __c_longjmp: new Tag({ parameters: ['i32'] }) }
  }

  get stackPointer (): WebAssembly.Global { return this.#stackPointer }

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
    if (dynamic.memorySize > 0) memoryBase = this.#memory.grow(Math.ceil(dynamic.memorySize / PAGE)) * PAGE
    return { memoryBase, tableBase: this.#placeSlots(dynamic.tableSize, 2 ** dynamic.tableAlignment) }
  }

  #placeSlots (count: number, alignment: number): number {
    if (count === 0) return 0
    const base = align(this.table.length, alignment)
    this.table.grow(base + count - this.table.length)
    return base
  }

  /** Takes `count` table slots, the same in every thread that applies the same entries. */
  reserveSlots (count: number): number {
    return this.#placeSlots(count, 1)
  }

  /**
   * The main module and the libraries it needs, in the order given, then what they took from each other. The first thread
   * (`thread` undefined) places them, applies their relocations and runs their constructors; a thread it started is told
   * where they are and gets thread-local storage of its own.
   */
  start (needed: readonly LibrarySource[], placements: readonly Placement[] | undefined, thread: ThreadStart | undefined): Linked {
    if (this.#memory.buffer.byteLength < this.#stackHigh) {
      this.#memory.grow(Math.ceil((this.#stackHigh - this.#memory.buffer.byteLength) / PAGE))
    }
    const unresolved: Unresolved[] = []
    const stack = thread?.stack ?? this.#stackHigh
    this.#stackPointer.value = stack
    const instance = this.#instantiate(MAIN_HANDLE, this.#main.module, this.#main.symbols, { memoryBase: this.#memoryBase, tableBase: 1 }, unresolved)
    const main: Loaded = { handle: MAIN_HANDLE, path: '', symbols: this.#main.symbols, instance, memoryBase: this.#memoryBase, tlsBase: undefined }
    this.#loaded.set(MAIN_HANDLE, main)
    if (thread !== undefined) {
      // Set before any library asks the main module to allocate its thread-local storage.
      const tls = instance.exports.__tls_base
      if (tls !== undefined) (tls as WebAssembly.Global).value = thread.tls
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
      const entry: Loaded = { handle: library.handle, path: library.path, symbols, instance, memoryBase: placement.memoryBase, tlsBase: undefined }
      this.#loaded.set(library.handle, entry)
      fresh.push(entry)
      entry.tlsBase = role === 'thread' ? this.#initTls(instance) : this.#tlsOf(instance)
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
        for (const entry of fresh) call(entry.instance, '__wasm_call_ctors')
        if (initial) call(this.mainInstance, '_initialize')
      }
    }
  }

  #grow (length: number): void {
    if (this.table.length < length) this.table.grow(length - this.table.length)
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

  #instantiate (handle: number, module: WebAssembly.Module, symbols: ModuleSymbols, placement: Placement, unresolved: Unresolved[]): WebAssembly.Instance {
    const imports: Record<string, Record<string, unknown>> = {}
    for (const entry of symbols.info.imports) {
      const from = imports[entry.module] ??= {}
      from[entry.name] = this.#importOf(handle, entry, symbols, placement, unresolved)
    }
    return new this.#wasm.Instance(module, imports as WebAssembly.Imports)
  }

  #global (value: 'i32' | 'i64', mutable: boolean, initial: number): WebAssembly.Global {
    return new this.#wasm.Global({ value, mutable }, value === 'i64' ? BigInt(initial) as unknown as number : initial)
  }

  #importOf (handle: number, entry: ImportInfo, symbols: ModuleSymbols, placement: Placement, unresolved: Unresolved[]): unknown {
    const { module, name } = entry
    if (module === 'env') {
      if (entry.kind === 'memory') return this.#memory
      if (entry.kind === 'table') return this.table
      if (entry.kind === 'tag') return this.#tags[name]
      if (name === '__stack_pointer') return this.#stackPointer
      if (entry.kind === 'global') {
        const value = name === '__memory_base' ? placement.memoryBase : name === '__table_base' ? placement.tableBase : undefined
        if (value === undefined) throw new LinkError(`the import env.${name} is not one this linker provides`)
        return this.#global(entry.value as 'i32', entry.mutable, value)
      }
      return this.#function(entry, symbols)
    }
    if (module !== 'GOT.mem' && module !== 'GOT.func') return this.#link(module, name)
    if (entry.kind !== 'global') throw new LinkError(`the import ${module}.${name} is not a global`)
    const known: Record<string, number> = handle === MAIN_HANDLE ? { __stack_low: this.#stackLow, __stack_high: this.#stackHigh, __heap_base: this.#stackHigh } : {}
    const global = this.#global(entry.value as 'i32', entry.mutable, known[name] ?? 0)
    if (module === 'GOT.mem' && name in known) return global
    // A thread-local symbol's address depends on the storage this thread is about to allocate, so every
    // entry is filled in after the group of libraries is in place.
    unresolved.push({ module: symbols, kind: module, name, global })
    return global
  }

  /** The export of a loaded module with that name, the main module first. */
  #find (name: string, only?: number): { readonly from: Loaded, readonly value: unknown } | undefined {
    for (const from of only === undefined ? this.#loaded.values() : [this.#need(only)]) {
      const value = (from.instance.exports as Record<string, unknown>)[name]
      if (value !== undefined) return { from, value }
    }
    return undefined
  }

  #need (handle: number): Loaded {
    const found = this.#loaded.get(handle)
    if (found === undefined) throw new LinkError('Invalid module handle')
    return found
  }

  #function (entry: ImportInfo, symbols: ModuleSymbols): Callable {
    const wanted = symbols.typeOfImport(entry) as FunctionType
    const lookup = (): Callable | undefined => {
      const found = this.#find(entry.name)
      if (found === undefined) return undefined
      const type = found.from.symbols.functionType(entry.name)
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

  /** The table slot of a function: one for each, in every module that takes its address. */
  #slot (fn: Callable): number {
    let index = this.#slots.get(fn)
    if (index === undefined) {
      index = this.table.length
      this.table.grow(1, fn as unknown as null)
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
    for (const { module, kind, name, global } of unresolved) {
      const found = this.#find(name)
      if (found === undefined) {
        if (module.isWeakImport(kind, name)) continue
        throw new LinkError(`unresolved symbol ${kind}.${name}`)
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

  /** Whether `symbol` of `handle` (0: of any module) is one `dlsym` can give. */
  lookup (handle: number, name: string): { readonly kind: 'function' | 'data' } | undefined {
    const found = this.#find(name, handle === 0 ? undefined : handle)
    if (found === undefined || (found.from.symbols.flags(name) & Flags.HIDDEN) !== 0) return undefined
    return { kind: typeof found.value === 'function' ? 'function' : 'data' }
  }

  /** Whether taking the address of this function would add a table slot, which every other thread then has to add. */
  needsSlot (handle: number, name: string): boolean {
    const found = this.#find(name, handle === 0 ? undefined : handle)
    return typeof found?.value === 'function' && !this.#slots.has(found.value as Callable)
  }

  /** `dlsym`: a function's table slot, or the address of data, of this thread's copy when it is thread-local. */
  symbol (handle: number, name: string): number {
    const found = this.#find(name, handle === 0 ? undefined : handle)
    if (found === undefined || (found.from.symbols.flags(name) & Flags.HIDDEN) !== 0) throw new LinkError(`symbol not found: ${name}`)
    if (typeof found.value === 'function') return this.#slot(found.value as Callable)
    if (typeof found.value !== 'object' || found.value === null) throw new LinkError(`${name} is neither a function nor data`)
    return this.#address(found.from, name, found.value as WebAssembly.Global)
  }
}

function call (instance: WebAssembly.Instance, name: string): void {
  const fn = instance.exports[name]
  if (typeof fn === 'function') (fn as () => void)()
}
