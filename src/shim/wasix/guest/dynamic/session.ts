// One thread's side of its program's libraries: it asks the kernel what to load and where others put it, keeps this
// thread's linker level with the kernel's record (log.ts), and tells the kernel what it placed.

import { readModuleInfo } from '../../module-info.js'
import { addArena } from '../../arena/rewrite.js'
import { allowCallCasts, allowsCasts } from '../../call-casts.js'
import { followMemoryGrowth } from '../../memory-bounds.js'
import type { AnyCallName } from '../../abi.js'
import { Flag } from '../../channel.js'
import type { PlacedLibrary } from '../../messages.js'
import type { Link } from '../link.js'
import type { Guest } from '../types.js'
import type { ScalarKind } from '../wasm-writer.js'
import { addTypes } from '../local/functions.js'
import { decodeState } from '../saved.js'
import { VALUE_TYPES } from '../local/value-types.js'
import { Linker, LinkError, type LibrarySource, type Placement, type StaticMain } from './linker.js'
import { RTLD_GLOBAL, type LinkEntry, type LoadPlan, type Planned, type Placed } from './log.js'
import { LeftStack } from '../local/preempt.js'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** A kernel call whose answer carries bytes: they are taken before the thread attends to anything, which may call again. */
function ask (guest: Guest, name: AnyCallName, ...args: ReadonlyArray<number | bigint>): { errno: number, data: Uint8Array } {
  const errno = guest.channel.call(name, args)
  const data = guest.channel.answerData()
  guest.attend()
  return { errno, data }
}

/** A program linked statically that opens libraries, and the record it keeps already, of its table (local/closure-record.ts). */
export interface StaticProgram {
  readonly main: StaticMain
  /** Runs `work` while no other thread changes the record, with this thread level with it and every slot of it in its table. */
  readonly locked: <T>(work: () => T) => T
  /** Records a change this thread already made, once every other thread that runs has repeated it. */
  readonly entry: (name: AnyCallName, ...args: number[]) => number
}

export class Session {
  readonly #static: StaticProgram | undefined
  readonly linker: Linker
  readonly #guest: Guest
  readonly #sources = new Map<number, LibrarySource>()
  #applied = 0
  #busy = false

  constructor (guest: Guest, link: Link, program?: StaticProgram) {
    this.#guest = guest
    this.#static = program
    for (const library of guest.run.libraries) this.#sources.set(library.handle, sourceOf(library))
    this.linker = new Linker({
      wasm: guest.wasm,
      memory: guest.run.memory,
      arena: guest.run.arena,
      link,
      // What the reference says and exits with (NOEXEC) when a function has no definition anywhere.
      missing: (name) => this.fail(`WASI error: Dynamically-linked symbol not found or has bad type: ${name}`, 45),
      construct: (fn) => { construct(guest, fn) },
      placed: () => { guest.onPlaced?.() },
      main: program?.main
    }, guest.run.module, guest.run.info)
  }

  /** Ends the program for a failure nothing can recover from, saying why on its stderr, as the reference does. */
  fail (message: string, code = 1): never {
    const bytes = encoder.encode(`${message}\n`)
    // Below what the thread has on its stack: it never goes on.
    const at = this.#static === undefined ? this.linker.scratch : (Number(this.linker.stackPointer.value) >>> 0) - bytes.length
    this.#guest.memory.bytes(at, bytes.length).set(bytes)
    this.#guest.call('$dl_fail', at, bytes.length, code)
    return this.#guest.end()
  }

  /** The program's first thread places what its main module needs; a thread it starts copies what that did. */
  start (): void {
    const { run } = this.#guest
    try {
      if (run.entry.kind === 'thread') {
        const stack = this.#guest.memory.readU32(run.entry.start)
        const tls = this.#guest.memory.readU32(run.entry.start + 4)
        this.#busy = true
        try { this.#catchUp({ stack, tls }) } finally { this.#busy = false }
        return
      }
      // A copy of a program that was running (fork): its memory holds the libraries' data as it was, so they are placed
      // where they were and nothing of them is initialised again. The stack pointer comes back with the saved stack.
      if (run.entry.kind === 'rewind') {
        this.linker.resumed = new Map(decodeState(run.entry.stack.frames).tls)
        this.#busy = true
        try { this.#catchUp({ stack: 0, tls: 0 }) } finally {
          this.linker.resumed = undefined
          this.#busy = false
        }
        return
      }
      this.#locked(() => {
        const plan = this.#plan('$dl_needed')
        if (plan === undefined) return this.fail('error: Linker error: a library the program needs is not one this host can run')
        const linked = this.linker.start(plan.libraries.map((planned) => this.#source(planned)), undefined, undefined)
        this.#publish(plan, linked.placements)
        // Before the constructors, which may save and switch stacks.
        this.#guest.instance = this.linker.mainInstance
        linked.initialize()
      })
    } catch (error) {
      if (!this.#guest.left && isLinkFailure(error)) this.fail(`error: Linker error: ${error.message}`)
      throw error
    }
  }

  /**
   * Runs `work` with every library in place in this thread and none being loaded by another: what a copy of the program
   * is made under. `work` is given where each module's thread-local storage is.
   */
  forking<T> (work: (tls: Array<[number, number]>) => T): T {
    return this.#locked(() => work(this.linker.tlsBases()))
  }

  /** Applies what other threads did since this one last looked; also called when the kernel flags the thread. */
  attend (): void {
    // A busy thread leaves the flag up: what was added while it applied the record would otherwise never be heard of.
    if (this.#busy) return
    this.#busy = true
    try {
      while ((this.#guest.channel.flags & Flag.LINK) !== 0) {
        this.#guest.channel.clearFlag(Flag.LINK)
        this.#catchUp(undefined)
      }
    } finally { this.#busy = false }
  }

  /** `dlopen` of a path: the handle, or the reason it failed. */
  open (pathPtr: number, pathLength: number, libraryPathPtr: number, libraryPathLength: number, flags: number): { handle: number } | { errno: number, message: string } {
    return this.#locked(() => {
      const answer = ask(this.#guest, '$dl_open', pathPtr, pathLength, libraryPathPtr, libraryPathLength, flags)
      if (answer.errno !== 0) return { errno: answer.errno, message: decoder.decode(answer.data) }
      const plan = JSON.parse(decoder.decode(answer.data)) as LoadPlan
      const open = (flags & RTLD_GLOBAL) !== 0
      if (open) this.linker.show(plan.root)
      if (plan.libraries.length === 0) return { handle: plan.root }
      // Other threads learn this from the record; this one does not replay what it does itself.
      if (!open) for (const planned of plan.libraries) this.linker.hide(planned.handle)
      const length = this.linker.table.length
      let published = false
      try {
        const linked = this.linker.load(plan.libraries.map((planned) => this.#source(planned)), undefined)
        this.#publish(plan, linked.placements)
        published = true
        linked.initialize()
      } catch (error) {
        // A constructor that trapped is a library that failed to load; a program that exited in one is ending.
        if (this.#guest.left || !isLinkFailure(error)) throw error
        // The slots a library that did not load took stay taken, so every other thread's table grows by as many.
        const grown = this.linker.table.length - length
        if (!published && grown > 0) this.#entry('$dl_slots', grown)
        return { errno: 45, message: `failed to load module: ${error.message}` }
      }
      return { handle: plan.root }
    })
  }

  /** `dlsym` of a name the caller checked with the linker: its address in this thread. */
  symbol (handle: number, name: string, namePtr: number, nameLength: number): number {
    if (!this.linker.needsSlot(handle, name)) return this.linker.symbol(handle, name)
    return this.#locked(() => {
      const added = this.linker.needsSlot(handle, name)
      const address = this.linker.symbol(handle, name)
      if (added) this.#entry('$dl_symbol', handle, namePtr, nameLength)
      return address
    })
  }

  /** Table slots, taken by every thread at the same places. */
  reserveSlots (count: number): number {
    return this.#locked(() => {
      const base = this.linker.reserveSlots(count)
      this.#entry('$dl_slots', count)
      return base
    })
  }

  publishClosure (slot: number, backing: number, environment: number, argumentsAt: number, argumentCount: number, resultsAt: number, resultCount: number): number {
    return this.#locked(() => this.#entry('$dl_closure', slot, backing, environment, argumentsAt, argumentCount, resultsAt, resultCount))
  }

  publishClosureFree (slot: number): number {
    return this.#locked(() => this.#entry('$dl_closure_free', slot))
  }

  /** Runs `work` while no other thread changes the record, with this thread level with it. */
  #locked<T> (work: () => T): T {
    if (this.#static !== undefined) return this.#static.locked(work)
    this.#guest.call('$dl_lock')
    const busy = this.#busy
    this.#busy = true
    try {
      if (!busy && this.#applied > 0) this.#catchUp(undefined)
      return work()
    } finally {
      this.#busy = busy
      this.#guest.call('$dl_unlock')
    }
  }

  /** Records a change of this thread's table and waits until every other thread that runs has repeated it. */
  #entry (name: AnyCallName, ...args: number[]): number {
    if (this.#static !== undefined) return this.#static.entry(name, ...args)
    const errno = this.#guest.call(name, ...args)
    // An entry the kernel refused is not in the record: counting it would skip the next real one.
    if (errno === 0) this.#applied++
    return errno
  }

  #publish (plan: LoadPlan, placements: readonly Placement[]): void {
    plan.libraries.forEach((planned, index) => {
      const placed = placements[index] as Placement
      this.#guest.call('$dl_place', planned.handle, placed.memoryBase, placed.tableBase)
    })
    this.#entry('$dl_commit')
  }

  #plan (name: '$dl_needed'): LoadPlan | undefined {
    const answer = ask(this.#guest, name)
    return answer.errno === 0 ? JSON.parse(decoder.decode(answer.data)) as LoadPlan : undefined
  }

  #catchUp (thread: { stack: number, tls: number } | undefined): void {
    for (;;) {
      const entries = JSON.parse(decoder.decode(ask(this.#guest, '$dl_log', this.#applied).data)) as LinkEntry[]
      if (entries.length === 0) break
      // Another thread may have grown the memory to place these. The engine tells a thread of that when it gets to it,
      // which can be after the thread writes there; asking for no more pages brings this thread's bounds level now.
      this.#guest.run.memory.grow(0)
      for (const entry of entries) {
        if (entry.op === 'load' && this.#applied === 0 && thread !== undefined) {
          this.#hide(entry.libraries)
          this.linker.start(entry.libraries.map((placed: Placed) => this.#source(placed)), entry.libraries, thread)
        } else if (entry.op === 'load' || entry.op === 'global' || entry.op === 'symbol') this.repeat(entry)
        else if (entry.op === 'slots') this.linker.reserveSlots(entry.count)
        else if (entry.op === 'closure') {
          this.#guest.onClosure?.(entry.slot, {
            backing: entry.backing,
            environment: entry.environment,
            parameters: entry.parameters.map((code) => VALUE_TYPES[code] as ScalarKind),
            results: entry.results.map((code) => VALUE_TYPES[code] as ScalarKind)
          })
        } else if (entry.op === 'free') this.#guest.onClosureFree?.(entry.slot)
        this.#applied++
      }
    }
    this.#guest.call('$dl_applied', this.#applied)
  }

  /** Does what another thread did to the libraries. */
  repeat (entry: Extract<LinkEntry, { op: 'load' | 'global' | 'symbol' }>): void {
    if (entry.op === 'load') {
      this.#hide(entry.libraries)
      this.linker.load(entry.libraries.map((placed) => this.#source(placed)), entry.libraries)
    } else if (entry.op === 'global') this.linker.show(entry.handle)
    else this.linker.symbol(entry.handle, entry.name)
  }

  #hide (libraries: readonly Placed[]): void {
    for (const placed of libraries) if (placed.local === true) this.linker.hide(placed.handle)
  }

  #source (planned: Planned): LibrarySource {
    let source = this.#sources.get(planned.handle)
    if (source === undefined) {
      const parts: Uint8Array[] = []
      let length = 0
      for (;;) {
        const { data } = ask(this.#guest, '$dl_bytes', planned.handle, length)
        parts.push(data)
        length += data.length
        if (data.length === 0) break
      }
      const bytes = new Uint8Array(length)
      let at = 0
      for (const part of parts) { bytes.set(part, at); at += part.length }
      // The thread is blocked, so nothing can be posted to it; a Worker may compile any size synchronously.
      // A program with the arena has libraries that reach it too.
      // A library's calls allow another type where the program's do.
      const own = this.#guest.run.arena === undefined ? bytes : addArena(bytes)
      const followed = followMemoryGrowth(own, this.#guest.run.info.sizePage)
      const runnable = allowsCasts(this.#guest.run.info) ? allowCallCasts(followed) : followed
      source = { handle: planned.handle, path: planned.path, preload: planned.preload, module: new this.#guest.wasm.Module(runnable as Uint8Array<ArrayBuffer>), info: readModuleInfo(own) }
      this.#sources.set(planned.handle, source)
      addTypes(this.#guest, source.info.types)
    }
    return source
  }
}

/**
 * A library's constructors are called from here and not from the program's own code, so a stack they unwind (`setjmp`,
 * `longjmp`) is put back here too. There is nothing to copy them into for `fork`, which is refused meanwhile.
 */
function construct (guest: Guest, fn: () => void): void {
  guest.constructing++
  try {
    for (;;) {
      try { fn() } catch (error) { if (!(error instanceof LeftStack)) throw error }
      const unwound = guest.onUnwound
      if (unwound === undefined) break
      guest.onUnwound = undefined
      unwound()
    }
  } finally { guest.constructing-- }
}

function isLinkFailure (error: unknown): error is Error {
  return error instanceof LinkError || error instanceof WebAssembly.LinkError || error instanceof WebAssembly.CompileError || error instanceof WebAssembly.RuntimeError
}

function sourceOf (library: PlacedLibrary): LibrarySource {
  return { handle: library.handle, path: library.path, preload: library.preload, module: library.module, info: library.info }
}
