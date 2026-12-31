// The engine's stacks that a thread's contexts run on. Each is one WebAssembly.promising call, and the engine never gives back all a call
// that waited took: its stack leaves a mapping for as long as the tab lives, and the call some bytes of the thread's own stack until
// the event loop has had a turn. So a call does not end with its context: it is a loop that waits for the next one, and stays on in
// the Worker when the program has left it. How many there are is counted for the whole page (tab-share.ts), before each is made.

import { collectNow } from '../../collect.js'
import { STACK, TabShare, type Tab } from '../../tab-share.js'
import { trapValue } from '../trap.js'

/**
 * (type $v (func)) (import "r" "n" (func $next (param i32) (result (ref null $v)))) (import "r" "t" (tag $dropped))
 * (func (export "r") (param $id i32) (local $f (ref null $v))
 *   loop: $f = null; $f = $next($id); if null, return; try { call_ref $f } catch $dropped {}; again)
 * A function of a program that has ended would keep that program's whole memory. So the loop holds none while it waits, and it calls
 * the empty functions "0" to "7" before any other: an engine notes which functions a `call_ref` met, until they are too many to be of use.
 * Any other exception, and a trap, ends the call as it would end one of the context's own.
 */
const FIRSTS = [0, 1, 2, 3, 4, 5, 6, 7]
const LOOP = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x0e, 0x03, 0x60, 0x00, 0x00, 0x60, 0x01, 0x7f, 0x01, 0x63, 0x00, 0x60, 0x01, 0x7f, 0x00,
  0x02, 0x0e, 0x02, 0x01, 0x72, 0x01, 0x6e, 0x00, 0x01, 0x01, 0x72, 0x01, 0x74, 0x04, 0x00, 0x00,
  0x03, 2 + FIRSTS.length, 1 + FIRSTS.length, 0x02, ...FIRSTS.map(() => 0x00),
  0x07, 5 + 4 * FIRSTS.length, 1 + FIRSTS.length, 0x01, 0x72, 0x00, 0x01, ...FIRSTS.flatMap((n) => [0x01, 0x30 + n, 0x00, 2 + n]),
  0x0a, 38 + 3 * FIRSTS.length, 1 + FIRSTS.length, 0x24, 0x01, 0x01, 0x63, 0x00,
  0x03, 0x40, 0xd0, 0x00, 0x21, 0x01, 0x20, 0x00, 0x10, 0x00, 0x21, 0x01, 0x20, 0x01, 0xd1, 0x04, 0x40, 0x0f, 0x0b,
  0x06, 0x40, 0x20, 0x01, 0x14, 0x00, 0x07, 0x00, 0x0b, 0x0c, 0x00, 0x0b, 0x0b,
  ...FIRSTS.flatMap(() => [0x02, 0x00, 0x0b])
])

/** The most that wait for a next context. */
const MOST_KEPT = 1024
/** The same where the page is short of memory: a thread that drops one context for each it makes needs no new stack. */
const MOST_KEPT_WHEN_TIGHT = 16
/** Those that stay with a thread whose contexts have not come or gone for `REST_MS`: a deep recursion's others hold its memory, and are no use until the next. */
const KEPT_AT_REST = 64
const REST_MS = 10_000
/** How much longer each next time: a collection has the engine compile some of its programs' functions again. */
const REST_LONGER = 4
/** How many calls may end before the event loop is given a turn: each keeps 32 bytes of the thread's stack until then. */
const ENDED_BEFORE_A_TURN = 1024

/** So many stacks that ended are given back at once where the page is short of memory. */
const LOOSE_BEFORE_COLLECTING = 64

type Entry = () => void
interface Engine {
  readonly promising: (fn: Function) => (...args: unknown[]) => Promise<void>
  readonly Suspending: new (fn: Function) => object
  readonly Tag: new (type: { parameters: string[] }) => object
  readonly Exception: new (tag: object, values: unknown[]) => unknown
}

interface Loop {
  /** What it runs first, until it has asked for it. */
  first: Entry | undefined
  /** Gives a waiting one its next function, or none: it ends then. */
  give: ((entry: Entry | null) => void) | undefined
  /** Said once the function it runs has returned, or was dropped. */
  done: (() => void) | undefined
  failed: ((error: unknown) => void) | undefined
  /** Its context was dropped, and it is to come round. */
  coming: boolean
}

export class KeptStacks {
  share = new TabShare()
  readonly #loops = new Map<number, Loop>()
  readonly #idle: Loop[] = []
  /** The calls whose context was dropped and that have not come round yet. */
  #coming = 0
  #running = 0
  /** Contexts that are made and have not run. */
  #promised = 0
  /** Stacks whose call has ended: the engine takes them again for the next, until a collection unmaps them and leaves its mappings. */
  #loose = 0
  #held: Int32Array | undefined
  #collecting = false
  readonly #collections = new FinalizationRegistry(() => { this.#collected() })
  /** How many are counted for the page, the loose ones among them. */
  #counted = 0
  #ended = 0
  #made = 0
  #start: ((id: number) => Promise<void>) | undefined
  /** The empty functions the first loop is still to call. */
  #firsts: Entry[] = []
  #tag: object | undefined
  /** Contexts that came or went, by which a thread is seen to rest. */
  #turns = 0
  #resting: ReturnType<typeof setTimeout> | undefined
  #restMs = REST_MS
  /** Set where the engine takes no such loop: each context is a call of its own then. */
  #plain = false

  /** The thread that runs from now on counts there. */
  countIn (tab: Tab | undefined, held: SharedArrayBuffer | undefined): void {
    this.share = new TabShare(tab)
    this.#held = held === undefined ? undefined : new Int32Array(held)
  }

  /** The thread's own entry waits on a stack too, in a program with contexts: there in any case, so it is not refused. */
  enters (): void {
    this.promise(true)
    this.#promised--
    this.#running++
  }

  left (): void {
    this.#running--
    this.#settle(true)
  }

  #count (by: number): void {
    this.#counted += by
    if (this.#held !== undefined) Atomics.store(this.#held, 0, this.#counted)
  }

  get #needed (): number { return this.#running + Math.max(this.#idle.length + this.#coming, this.#promised) }

  /** Takes off the count what no context needs: `made`, it was a stack and is loose now. */
  #settle (made: boolean): void {
    const over = this.#counted - this.#loose - this.#needed
    if (over <= 0) return
    if (!made) {
      this.#count(-over)
      this.share.give(STACK, over, false)
      return
    }
    // The engine says of no collection; an object nobody has goes at the one its stacks do.
    if (this.#loose === 0) this.#collections.register({}, 0)
    this.#loose += over
    if (this.#shouldCollect && !this.#collecting) {
      this.#collecting = true
      setTimeout(() => { this.#collecting = false; if (this.#shouldCollect) this.#collect() }, 0)
    }
  }

  get #shouldCollect (): boolean { return this.#loose >= LOOSE_BEFORE_COLLECTING && this.share.tight }

  #collect (): void {
    collectNow()
    this.#collected()
  }

  #collected (): void {
    this.#count(-this.#loose)
    this.share.give(STACK, this.#loose)
    this.#loose = 0
  }

  /** Room for one more context, asked for as it is made; `there` for one that cannot be refused. */
  promise (there = false): boolean {
    this.#promised++
    if (this.#needed <= this.#counted - this.#loose) return true
    if (this.#loose > 0) { this.#loose--; return true }
    if (there) this.share.add(STACK)
    else if (!this.share.take(STACK)) { this.#promised--; return false }
    this.#count(1)
    return true
  }

  /** A context that never ran is gone. */
  unpromise (): void {
    this.#promised--
    this.#settle(false)
  }

  #engine (wasm: typeof WebAssembly): Engine { return wasm as unknown as Engine }

  #ready (wasm: typeof WebAssembly): boolean {
    if (this.#plain) return false
    if (this.#start !== undefined) return true
    const { promising, Suspending, Tag } = this.#engine(wasm)
    try {
      const tag = new Tag({ parameters: [] })
      const { exports } = new wasm.Instance(new wasm.Module(LOOP), { r: { n: new Suspending((id: number) => this.#next(id)) as Function, t: tag as WebAssembly.ExportValue } })
      this.#firsts = FIRSTS.map((n) => exports[String(n)] as Entry)
      this.#start = promising(exports.r as Function) as (id: number) => Promise<void>
      this.#tag = tag
      return true
    } catch {
      this.#plain = true
      return false
    }
  }

  /** What a loop runs next: called by it first of all, and each time its function is over. */
  #next (id: number): Entry | null | Promise<Entry | null> {
    const empty = this.#firsts.pop()
    if (empty !== undefined) return empty
    const loop = this.#loops.get(id) as Loop
    if (loop.first !== undefined) {
      const { first } = loop
      loop.first = undefined
      return first
    }
    const { done } = loop
    loop.done = loop.failed = undefined
    if (loop.coming) { loop.coming = false; this.#coming-- } else this.#running--
    done?.()
    const kept = this.#idle.length
    if (kept >= this.#promised && kept >= (this.share.tight ? MOST_KEPT_WHEN_TIGHT : MOST_KEPT)) return null
    this.#idle.push(loop)
    this.#turns++
    this.#restLater()
    return new Promise((resolve) => { loop.give = resolve })
  }

  #over (id: number, error?: { readonly error: unknown }): void {
    const loop = this.#loops.get(id) as Loop
    this.#loops.delete(id)
    this.#ended++
    if (loop.coming) this.#coming--
    if (error !== undefined) {
      // One that was dropped with a trap was taken off the count then.
      if (loop.failed !== undefined) this.#running--
      loop.failed?.(error.error)
    }
    this.#settle(true)
  }

  /** Apart from `run`: what waits for the loop's end lives as long as the loop, and is not to hold the function that was its first. */
  #begin (loop: Loop): void {
    const id = ++this.#made
    this.#loops.set(id, loop)
    ;(this.#start as (id: number) => Promise<void>)(id).then(() => { this.#over(id) }, (error: unknown) => { this.#over(id, { error }) })
  }

  /** Runs a context's function on a stack of its own, and settles when it has returned or thrown. `dropped` hears how it is dropped. */
  async run (wasm: typeof WebAssembly, entry: Entry, begun: (drop: (catchable: boolean) => unknown) => void): Promise<void> {
    if (this.#ended >= ENDED_BEFORE_A_TURN || this.#shouldCollect) await this.turn()
    const ready = this.#ready(wasm)
    // A stack dropped a moment ago comes back within some microtasks.
    while (ready && this.#idle.length === 0 && this.#coming > 0) await Promise.resolve()
    this.#promised--
    this.#running++
    this.#turns++
    if (!ready) {
      let counted = true
      begun(() => {
        counted = false
        this.#running--
        this.#settle(true)
        return trapValue(wasm)
      })
      try {
        await this.#engine(wasm).promising(entry)()
      } finally {
        this.#ended++
        if (counted) { this.#running--; this.#settle(true) }
      }
      return
    }
    await new Promise<void>((resolve, reject) => {
      const kept = this.#idle.pop()
      const loop: Loop = kept ?? { first: entry, give: undefined, done: undefined, failed: undefined, coming: false }
      loop.done = resolve
      loop.failed = reject
      begun((catchable) => {
        loop.done = loop.failed = undefined
        this.#running--
        if (catchable) {
          loop.coming = true
          this.#coming++
          return new (this.#engine(wasm).Exception)(this.#tag as object, [])
        }
        this.#settle(true)
        return trapValue(wasm)
      })
      if (kept !== undefined) {
        const give = kept.give as (entry: Entry | null) => void
        kept.give = undefined
        give(entry)
        return
      }
      this.#begin(loop)
    })
  }

  /** Lets the event loop have its turn, in which the engine takes back what the calls that ended left on the thread's stack. */
  async turn (): Promise<void> {
    this.#ended = 0
    await new Promise<void>((resolve) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => { port1.close(); resolve() }
      port2.postMessage(0)
    })
    if (this.#shouldCollect) this.#collect()
  }

  /** Ends those that wait for a context, all but `keep`: the page wants its memory. */
  letGo (keep = 0): void {
    // The last ones used stay.
    const all = this.#idle.splice(0, Math.max(0, this.#idle.length - keep))
    for (const loop of all) loop.give?.(null)
    // Off the count once each has ended (#over).
  }

  /** Once no context has come or gone for a while, those that wait go but for a few. */
  #restLater (): void {
    if (this.#resting !== undefined || this.#idle.length <= KEPT_AT_REST) return
    const seen = this.#turns
    this.#resting = setTimeout(() => {
      this.#resting = undefined
      if (this.#turns !== seen) { this.#restLater(); return }
      this.#restMs *= REST_LONGER
      void this.rest(KEPT_AT_REST)
    }, this.#restMs)
    // Node keeps a process for a timer, and this one is not the program's.
    ;(this.#resting as { unref?: () => void }).unref?.()
  }

  /**
   * The program has no use for more than `keep` stacks that wait, or has not used them for long: the memory of the others goes back to the
   * computer. Only a whole collection at once does it: one in steps leaves the memory with the engine.
   */
  async rest (keep: number): Promise<void> {
    if (!this.share.roomy || this.#idle.length + this.#coming + this.#loose <= keep) return
    await this.turn()
    this.letGo(keep)
    await this.turn()
    // Also where the engine has collected them by itself meanwhile, in steps: their memory is still with it.
    this.#collect()
  }
}

/** This Worker's. */
export const keptStacks = new KeptStacks()
