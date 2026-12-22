// One thread's side of its program's libraries: it asks the kernel what to load and where others put it, keeps this
// thread's linker level with the kernel's record (log.ts), and tells the kernel what it placed.

import { readModuleInfo } from '../../module-info.js'
import type { AnyCallName } from '../../abi.js'
import { Flag } from '../../channel.js'
import type { PlacedLibrary } from '../../messages.js'
import type { Link } from '../link.js'
import type { Guest } from '../types.js'
import { Linker, LinkError, type LibrarySource, type Placement } from './linker.js'
import { closureApplierOf, libraryWatchersOf } from './shared.js'
import type { LinkEntry, LoadPlan, Planned, Placed } from './log.js'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** A kernel call whose answer carries bytes: they are taken before the thread attends to anything, which may call again. */
function ask (guest: Guest, name: AnyCallName, ...args: ReadonlyArray<number | bigint>): { errno: number, data: Uint8Array } {
  const errno = guest.channel.call(name, args)
  const data = guest.channel.answerData()
  guest.attend()
  return { errno, data }
}

export class Session {
  readonly linker: Linker
  readonly #guest: Guest
  readonly #sources = new Map<number, LibrarySource>()
  readonly #closureRanges: Array<{ base: number, count: number }> = []
  #applied = 0
  #busy = false

  constructor (guest: Guest, link: Link) {
    this.#guest = guest
    for (const library of guest.run.libraries) this.#remember(sourceOf(library))
    this.linker = new Linker({
      wasm: guest.wasm,
      memory: guest.run.memory,
      link,
      // What the reference says and exits with (NOEXEC) when a function has no definition anywhere.
      missing: (name) => this.fail(`WASI error: Dynamically-linked symbol not found or has bad type: ${name}`, 45)
    }, guest.run.module, guest.run.info)
    // What closures and reflection read of a program that imports them instead of exporting them.
    Object.assign(guest, { table: this.linker.table, stackPointer: this.linker.stackPointer })
  }

  /** Ends the program for a failure nothing can recover from, saying why on its stderr, as the reference does. */
  fail (message: string, code = 1): never {
    this.#guest.channel.call('$dl_fail', [code], encoder.encode(`${message}\n`).slice(0, 4096))
    this.#guest.attend()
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
      this.#locked(() => {
        const plan = this.#plan('$dl_needed')
        if (plan === undefined) return this.#guest.end()
        const linked = this.linker.start(plan.libraries.map((planned) => this.#source(planned)), undefined, undefined)
        this.#publish(plan, linked.placements)
        linked.initialize()
      })
    } catch (error) {
      if (!this.#guest.left && isLinkFailure(error)) this.fail(`error: Linker error: ${error.message}`)
      throw error
    }
  }

  /** Applies what other threads did since this one last looked; also called when the kernel flags the thread. */
  attend (): void {
    this.#guest.channel.clearFlag(Flag.LINK)
    if (this.#busy) return
    this.#busy = true
    try { this.#catchUp(undefined) } finally { this.#busy = false }
  }

  /** `dlopen` of a path: the handle, or the reason it failed. */
  open (pathPtr: number, pathLength: number, libraryPathPtr: number, libraryPathLength: number, flags: number): { handle: number } | { errno: number, message: string } {
    return this.#locked(() => {
      const answer = ask(this.#guest, '$dl_open', pathPtr, pathLength, libraryPathPtr, libraryPathLength, flags)
      if (answer.errno !== 0) return { errno: answer.errno, message: decoder.decode(answer.data) }
      const plan = JSON.parse(decoder.decode(answer.data)) as LoadPlan
      if (plan.libraries.length === 0) return { handle: plan.root }
      try {
        const linked = this.linker.load(plan.libraries.map((planned) => this.#source(planned)), undefined)
        this.#publish(plan, linked.placements)
        linked.initialize()
      } catch (error) {
        // A constructor that trapped is a library that failed to load; a program that exited in one is ending.
        if (this.#guest.left || !isLinkFailure(error)) throw error
        return { errno: 45, message: `failed to load module: ${error.message}` }
      }
      return { handle: plan.root }
    })
  }

  /** `dlsym` of a name the caller checked with the linker: its address in this thread. */
  symbol (handle: number, name: string): number {
    if (!this.linker.needsSlot(handle, name)) return this.linker.symbol(handle, name)
    return this.#locked(() => {
      const added = this.linker.needsSlot(handle, name)
      const address = this.linker.symbol(handle, name)
      if (added) this.#entry({ op: 'symbol', handle, name })
      return address
    })
  }

  /** Table slots, taken by every thread at the same places. */
  reserveSlots (count: number): number {
    return this.#locked(() => this.#reserve(count))
  }

  #reserve (count: number, closures = false): number {
    const base = this.#slots(count, closures)
    this.#entry({ op: 'slots', count, closures })
    return base
  }

  #slots (count: number, closures: boolean): number {
    const base = this.linker.reserveSlots(count)
    if (closures) this.#closureRanges.push({ base, count })
    return base
  }

  /** Whether a slot is one set aside for closures, used or not. */
  isClosureSlot (slot: number): boolean {
    return this.#closureRanges.some(({ base, count }) => slot >= base && slot < base + count)
  }

  /** A table slot for a closure, the same in every thread; the kernel holds which are free. */
  takeClosureSlot (): number | undefined {
    return this.#locked(() => {
      const free = this.#take()
      if (free !== undefined) return free
      const count = 100
      let base: number
      try {
        base = this.#reserve(count, true)
      } catch (error) {
        if (error instanceof RangeError) return undefined
        throw error
      }
      this.#guest.call('$dl_closure_give', base, count)
      return this.#take()
    })
  }

  #take (): number | undefined {
    const { data } = ask(this.#guest, '$dl_closure_take')
    return data.length === 0 ? undefined : JSON.parse(decoder.decode(data)) as number
  }

  freeClosureSlot (slot: number): void {
    this.#guest.call('$dl_closure_give', slot, 0)
  }

  /** Tells the other threads what a slot now holds. */
  closurePrepared (slot: number, description: unknown): void {
    this.#locked(() => { this.#entry({ op: 'closure', slot, description }) })
  }

  /** Runs `work` while no other thread changes the record, with this thread level with it. */
  #locked<T> (work: () => T): T {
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
  #entry (entry: LinkEntry): void {
    this.#guest.channel.call('$dl_entry', [], encoder.encode(JSON.stringify(entry)))
    this.#guest.attend()
    this.#applied++
  }

  #publish (plan: LoadPlan, placements: readonly Placement[]): void {
    plan.libraries.forEach((planned, index) => {
      const placed = placements[index] as Placement
      this.#guest.call('$dl_place', planned.handle, placed.memoryBase, placed.tableBase)
    })
    this.#guest.call('$dl_commit')
    this.#applied++
  }

  #plan (name: '$dl_needed'): LoadPlan | undefined {
    const answer = ask(this.#guest, name)
    return answer.errno === 0 ? JSON.parse(decoder.decode(answer.data)) as LoadPlan : undefined
  }

  #catchUp (thread: { stack: number, tls: number } | undefined): void {
    for (;;) {
      const entries = JSON.parse(decoder.decode(ask(this.#guest, '$dl_log', this.#applied).data)) as LinkEntry[]
      if (entries.length === 0) break
      for (const entry of entries) {
        if (entry === null) {
          // Replaced by a later entry for the same slot.
        } else if (entry.op === 'load') {
          const sources = entry.libraries.map((placed: Placed) => this.#source(placed))
          if (this.#applied === 0 && thread !== undefined) this.linker.start(sources, entry.libraries, thread)
          else this.linker.load(sources, entry.libraries)
          this.#guest.instance = this.linker.mainInstance
        } else if (entry.op === 'symbol') this.linker.symbol(entry.handle, entry.name)
        else if (entry.op === 'slots') this.#slots(entry.count, entry.closures)
        else closureApplierOf(this.#guest)?.(entry.slot, entry.description)
        this.#applied++
      }
    }
    this.#guest.call('$dl_applied', this.#applied)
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
      source = { handle: planned.handle, path: planned.path, module: new this.#guest.wasm.Module(bytes), info: readModuleInfo(bytes) }
      this.#remember(source)
    }
    return source
  }

  #remember (source: LibrarySource): void {
    this.#sources.set(source.handle, source)
    for (const watcher of libraryWatchersOf(this.#guest)) watcher(source.info)
  }

  /** The modules of the libraries this thread has read so far. */
  get libraries (): LibrarySource[] {
    return [...this.#sources.values()]
  }
}

function isLinkFailure (error: unknown): error is Error {
  return error instanceof LinkError || error instanceof WebAssembly.LinkError || error instanceof WebAssembly.CompileError || error instanceof WebAssembly.RuntimeError
}

function sourceOf (library: PlacedLibrary): LibrarySource {
  return { handle: library.handle, path: library.path, module: library.module, info: library.info }
}
