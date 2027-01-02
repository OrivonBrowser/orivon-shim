// One thread's side of its program's libraries: it asks the kernel what to load and where others put it, keeps this
// thread's linker level with the kernel's record (log.ts), and tells the kernel what it placed.

import { readModuleInfo } from '../../module-info.js'
import { addArena } from '../../arena/rewrite.js'
import { allowCallCasts, allowsCasts } from '../../call-casts.js'
import { exportByTable } from '../../export-table.js'
import { followIn } from '../../memory-bounds.js'
import type { AnyCallName } from '../../abi.js'
import { Flag } from '../../channel.js'
import type { PlacedLibrary } from '../../messages.js'
import type { Link } from '../link.js'
import type { Guest } from '../types.js'
import type { ScalarKind } from '../wasm-writer.js'
import { addTypes } from '../local/functions.js'
import { decodeState } from '../saved.js'
import { VALUE_TYPES } from '../local/value-types.js'
import { type Group, Linker, LinkError, type LibrarySource, type Linked, type StaticMain } from './linker.js'
import { entriesOf, type LibraryEntry, type LinkEntry, type LoadPlan, type Placed, type TakenSlot } from './log.js'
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
  /** Records a change this thread already made, for every other thread to repeat. */
  readonly entry: (name: AnyCallName, ...args: number[]) => number
  /** Counts an entry this thread recorded itself. */
  readonly did: () => void
}

/** Functions told of in one entry of the record: what an entry holds goes to a thread in one answer. */
const MOST_TAKEN = 1000
const MOST_CLOSED = 64

interface Source extends LibrarySource { readonly contents?: string | undefined }

export class Session {
  readonly #static: StaticProgram | undefined
  readonly linker: Linker
  readonly #guest: Guest
  readonly #sources = new Map<number, Source>()
  /** What closed libraries were compiled to, the last ones, by their contents: a program may open its plugins again and again. */
  readonly #closed = new Map<string, Source>()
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
      // What glibc's loader says and exits with when a function has no definition anywhere; of a library of an earlier compiler, or a
      // program, what the reference does (NOEXEC).
      missing: (name, library) => library === undefined
        ? this.fail(`WASI error: Dynamically-linked symbol not found or has bad type: ${name}`, 45)
        : this.fail(`symbol lookup error: ${library}: undefined symbol: ${name}`, 127),
      construct: (fn) => { construct(guest, fn) },
      placed: () => { guest.modules = (guest.modules ?? 0) + 1; guest.onPlaced?.() },
      level: () => { guest.level() },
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
        const linked = this.linker.start(this.#group(plan), undefined)
        // Every thread gives the program's own functions the same slots as it starts.
        this.#commit(linked)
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
      // Other threads learn this from the record; this one does not replay what it does itself.
      if (plan.libraries.length === 0) {
        if (plan.global) this.linker.open(plan.root)
        return { handle: plan.root }
      }
      let published = false
      try {
        const linked = this.linker.load(this.#group(plan))
        this.#publish(linked.taken, false)
        this.#commit(linked)
        published = true
        linked.initialize()
      } catch (error) {
        // A constructor that trapped is a library that failed to load; a program that exited in one is ending.
        if (this.#guest.left || !isLinkFailure(error)) throw error
        if (!published) {
          const given = this.linker.given()
          this.#tell('$dl_give', given)
          // The slots stay in this thread's table, so every other thread's grows by as many.
          for (const [base, count] of given.slots) this.#entry('$dl_slots', base, count)
          for (const { handle } of plan.libraries) this.#sources.delete(handle)
        }
        return { errno: 45, message: `failed to load module: ${error.message}` }
      }
      return { handle: plan.root }
    })
  }

  /** What `close` is running the destructors of. */
  readonly #closing = new Set<number>()

  /**
   * `dlclose`: false for what is no open library. Where nothing holds a library any more its destructors run (`finalize`), and every
   * thread lets go of it, whose places the next library gets.
   */
  close (handle: number, finalize: (handle: number) => void): boolean {
    return this.#locked(() => {
      let answer = ask(this.#guest, '$dl_close', handle)
      if (answer.errno !== 0) return false
      // One closed by a destructor goes after the library whose destructor it is.
      if (this.#closing.size > 0) return true
      const holding = (): number[] => JSON.parse(decoder.decode(answer.data)) as number[]
      for (;;) {
        const closing = this.linker.unheld(holding())
        if (closing.length === 0) return true
        for (const library of closing) this.#closing.add(library)
        try {
          for (const library of closing) construct(this.#guest, () => { finalize(library) })
        } finally {
          for (const library of closing) this.#closing.delete(library)
        }
        // A destructor may have opened one of them again.
        answer = ask(this.#guest, '$dl_close', 0)
        const still = new Set(this.linker.unheld(holding()))
        const gone = closing.filter((library) => still.has(library))
        this.#unload(gone)
        this.#tell('$dl_unload', gone)
        this.#did()
      }
    })
  }

  #unload (handles: readonly number[]): void {
    const free = this.linker.anyExport('free') as ((address: number) => void) | undefined
    this.linker.unload(new Set(handles), (address) => { free?.(address) })
    for (const handle of handles) {
      const source = this.#sources.get(handle)
      this.#sources.delete(handle)
      if (source?.contents !== undefined) this.#closed.set(source.contents, source)
    }
    while (this.#closed.size > MOST_CLOSED) this.#closed.delete(this.#closed.keys().next().value as string)
  }

  /** `dlsym` of a name the caller checked with the linker: its address in this thread. */
  symbol (handle: number, name: string): number {
    if (!this.linker.needsSlot(handle, name)) return this.linker.symbol(handle, name).address
    return this.#locked(() => {
      const place = this.linker.needsSlot(handle, name) ? this.#freeSlot() : undefined
      const { address, taken } = this.linker.symbol(handle, name, place)
      this.#publish(taken, true)
      return address
    })
  }

  /** A slot a closed library left; undefined where there is none, with the table as long as any thread's. */
  #freeSlot (): number | undefined {
    const slot = this.#guest.call('$dl_slot')
    if (slot > 0) return slot
    this.linker.reach(-slot)
    return undefined
  }

  /** Table slots, taken by every thread at the same places. */
  reserveSlots (count: number): number {
    return this.#locked(() => {
      const base = this.linker.reserveSlots(count)
      this.#entry('$dl_slots', base, count)
      return base
    })
  }

  publishClosure (slot: number, backing: number, environment: number, argumentsAt: number, argumentCount: number, resultsAt: number, resultCount: number): number {
    return this.#locked(() => this.#entry('$dl_closure', slot, backing, environment, argumentsAt, argumentCount, resultsAt, resultCount))
  }

  publishClosureFree (slot: number): number {
    return this.#locked(() => this.#entry('$dl_closure_free', slot))
  }

  /** Closure slots this thread gives up; how long the record is with that. */
  publishClear (slots: readonly number[]): number {
    return this.#locked(() => {
      this.#tell('$dl_clear', slots)
      this.#did()
      return this.#applied
    })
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

  /** Records a change of this thread's table, for every other thread to repeat. */
  #entry (name: AnyCallName, ...args: number[]): number {
    if (this.#static !== undefined) return this.#static.entry(name, ...args)
    const errno = this.#guest.call(name, ...args)
    // An entry the kernel refused is not in the record: counting it would skip the next real one.
    if (errno === 0) this.#applied++
    return errno
  }

  /** A call that takes JSON. Nothing of the program runs before it is made: a signal's handler could make one like it. */
  #tell (name: AnyCallName, value: unknown, ...args: number[]): number {
    const errno = this.#guest.channel.tell(name, encoder.encode(JSON.stringify(value)), ...args)
    this.#guest.attend()
    return errno
  }

  /** Functions this thread gave slots, for the others to do the same; with `last` they are told. */
  #publish (taken: readonly TakenSlot[], last: boolean): void {
    for (let from = 0; from < taken.length; from += MOST_TAKEN) {
      this.#tell('$dl_functions', taken.slice(from, from + MOST_TAKEN), last && from + MOST_TAKEN >= taken.length ? 1 : 0)
      this.#did()
    }
  }

  #commit ({ placed }: Linked): void {
    this.#tell('$dl_commit', placed)
    this.#did()
  }

  /** An entry of the record is this thread's own doing. */
  #did (): void {
    if (this.#static !== undefined) this.#static.did()
    else this.#applied++
  }

  #group (plan: LoadPlan): Group
  #group (plan: Extract<LinkEntry, { op: 'load' }>): Group
  #group (plan: LoadPlan | Extract<LinkEntry, { op: 'load' }>): Group {
    return { ...plan, libraries: plan.libraries.map((library) => ({ ...library, ...this.#source(library) })) } as Group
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
        if (entry.op === 'load' && entry.needs !== undefined && thread !== undefined) this.linker.start(this.#group(entry), thread)
        else if (entry.op === 'load' || entry.op === 'global' || entry.op === 'functions' || entry.op === 'unload') this.repeat(entry)
        else if (entry.op === 'slots') this.linker.reach(entry.base + entry.count)
        else if (entry.op === 'closure') {
          this.#guest.onClosure?.(entry.slot, {
            backing: entry.backing,
            environment: entry.environment,
            parameters: entry.parameters.map((code) => VALUE_TYPES[code] as ScalarKind),
            results: entry.results.map((code) => VALUE_TYPES[code] as ScalarKind)
          })
        } else if (entry.op === 'clear') this.#guest.onClosuresClear?.(entry.slots)
        else if (entry.op === 'free') this.#guest.onClosureFree?.(entry.slot)
        this.#applied += entriesOf(entry)
      }
    }
    this.#guest.call('$dl_applied', this.#applied)
  }

  /** Does what another thread did to the libraries. */
  repeat (entry: LibraryEntry): void {
    if (entry.op === 'load') this.linker.load(this.#group(entry))
    else if (entry.op === 'global') this.linker.open(entry.handle)
    else if (entry.op === 'functions') this.linker.functions(entry.slots)
    else {
      this.linker.reach(entry.tableEnd)
      this.#unload(entry.handles)
    }
  }

  #source ({ handle, contents }: { readonly handle: number, readonly contents?: string | undefined }): LibrarySource {
    let source = this.#sources.get(handle)
    if (source === undefined && contents !== undefined && (source = this.#closed.get(contents)) !== undefined) {
      this.#sources.set(handle, source)
      return source
    }
    if (source === undefined) {
      const parts: Uint8Array[] = []
      let length = 0
      for (;;) {
        const { data } = ask(this.#guest, '$dl_bytes', handle, length)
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
      const followed = followIn(this.#guest.run.memory, own, this.#guest.run.info.sizePage)
      const runnable = allowsCasts(this.#guest.run.info) ? allowCallCasts(followed) : followed
      // The names are the library's as it came; what is compiled is what the rewriters made of it.
      const info = readModuleInfo(own)
      source = { contents, module: new this.#guest.wasm.Module(exportByTable(runnable, readModuleInfo(runnable)) as Uint8Array<ArrayBuffer>), info }
      this.#sources.set(handle, source)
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

function sourceOf ({ module, info }: PlacedLibrary): LibrarySource {
  return { module, info }
}
