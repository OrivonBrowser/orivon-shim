// Runs one thread from its entry to its end: instantiates the module over the shared memory, calls the entry, calls it
// again after a stack was unwound, and tells the kernel when it returns.

import { castHint } from '../call-casts.js'
import type { Entry, FromGuest, Run, RunMessage } from '../messages.js'
import { withNames } from '../export-table.js'
import { infoOfThread } from '../module-info.js'
import { Flag } from '../channel.js'
import { armCasts, levelledBy } from './casts.js'
import { crashed } from './crash.js'
import { instantiateDynamic } from './dynamic/index.js'
import { invokesOf, uncaught } from './exceptions.js'
import { createGuest } from './guest.js'
import { createLink, importObject } from './link.js'
import { closureRecordOf, growsTable } from './local/closure-record.js'
import { readyForLibraries } from './local/static-libraries.js'
import { placeStaticExports } from './local/static-symbols.js'
import { madeContexts } from './local/contexts.js'
import { keptStacks } from './local/kept-stacks.js'
import { tableOf } from './local/functions.js'
import { armPreemption, enterAlone, LeftStack } from './local/preempt.js'
import { stackState } from './reentry.js'
import type { Guest } from './types.js'
import { stamp } from '../stamp.js'

const SIGSEGV = 11

type EntryFunction = (...args: number[]) => unknown

/** The export an entry names, with what it is called with. */
function entryCall (guest: Guest, entry: Entry): { readonly fn: EntryFunction, readonly args: number[] } {
  if (entry.kind === 'rewind') return entryCall(guest, entry.entry)
  const name = entry.kind === 'main' ? '_start' : 'wasi_thread_start'
  const fn = guest.instance.exports[name]
  if (typeof fn !== 'function') throw new Error(`the program exports no ${name}`)
  return { fn: fn as EntryFunction, args: entry.kind === 'main' ? [] : [guest.run.tid, entry.start] }
}

/** True when the program switches between stacks, which needs its entry entered through `WebAssembly.promising`. */
function usesContexts (run: Pick<RunMessage, 'info'>): boolean {
  return run.info.imports.some((entry) => entry.kind === 'function' && entry.name.startsWith('context_'))
}

/** A trap of the program's own, with the signal it ends by once its handler has had its turn. */
class Crash {
  constructor (readonly trapped: unknown, readonly signal: number) {}
}

/** A failure of the host's own is not a crash of the program's. */
const ownFault = (guest: Guest, error: unknown): boolean =>
  guest.left !== true && guest.failure === undefined && (error instanceof guest.wasm.RuntimeError || error instanceof RangeError)

async function runToEnd (guest: Guest, tell: Parameters<typeof crashed>[2]): Promise<void> {
  const { run, wasm } = guest
  // A program's first thread alone: a stage costs a thread more than most of what it marks.
  const staged = run.entry.kind !== 'thread'
  if (staged) stamp(`thread ${String(run.tid)} has a Worker`)
  const invokes = invokesOf(guest)
  guest.onPlaced = invokes.bind
  const link = createLink(guest, invokes)
  guest.instance = run.info.dynamic === undefined
    ? withNames(new wasm.Instance(run.module, importObject(guest, link)), run.info)
    : await instantiateDynamic(guest, link)
  if (run.info.dynamic === undefined) {
    // Before the record: its slots come after these in every thread, in those that ran when they were reserved too.
    placeStaticExports(guest)
    readyForLibraries(guest, link)
    if (growsTable(guest)) closureRecordOf(guest).start(run.record)
  }
  invokes.bind()
  levelledBy(tableOf(guest), guest.level)
  if (run.info.dynamic === undefined) armCasts(wasm, run.module, guest.instance, tableOf(guest))
  if (staged) stamp(`thread ${String(run.tid)} starts`)
  const elsewhere = run.entry.kind === 'rewind' ? guest.onRewind?.(run.entry) : undefined

  const { fn, args } = entryCall(guest, run.entry)
  // Without stack switching the contexts calls say so (NOTSUP); the program still runs.
  const { promising } = wasm as unknown as { promising?: (fn: EntryFunction) => EntryFunction }
  const suspendable = (entry: EntryFunction): EntryFunction => usesContexts(run) && promising !== undefined ? promising(entry) : entry
  let next = { enter: suspendable(fn), args }
  // A child forked in another context goes on there, and calls the thread's entry once that context switches to it.
  await elsewhere?.()
  for (;;) {
    armPreemption(guest)
    const state = stackState(guest)
    // A child whose stack is moved to one that ends at the thread's entry has left the handler it was forked in.
    if (state.alone !== undefined && state.bottom !== state.alone.id) { state.alone = undefined; state.loops = [] }
    try {
      if (state.alone !== undefined) enterAlone(guest, state.alone)
      else await next.enter(...next.args)
    } catch (error) {
      const nobody = uncaught(guest, error)
      if (nobody !== undefined) {
        state.bottom = 0
        // Entered like the program's own function: what it unwinds (a handler of SIGABRT) comes back here.
        next = { enter: suspendable(nobody.fn), args: nobody.args }
        continue
      }
      if (!(error instanceof LeftStack)) {
        if (!ownFault(guest, error)) throw error
        const signal = crashed(guest, error, tell)
        // With no signal the handler jumped, and the stack it left is being unwound.
        if (signal !== undefined) throw new Crash(error, signal)
      }
    }
    const unwound = guest.onUnwound
    if (unwound === undefined) break
    guest.onUnwound = undefined
    const rest = unwound()
    if (rest !== undefined) await rest
  }
  guest.call('$ended', 0, 0)
}

/** Read again after a handler ran, which may have ended the program. */
const hasLeft = (guest: Guest | undefined): boolean => guest?.left === true

export async function runGuest (message: RunMessage, post: (message: FromGuest) => void, wasm: typeof WebAssembly): Promise<void> {
  let trap: { message: string, stack: string, signal?: number } | undefined
  let guest: Guest | undefined
  const waits = usesContexts(message)
  keptStacks.countIn(message.tab, message.stacks)
  if (waits) keptStacks.enters()
  const tell: Parameters<typeof crashed>[2] = (fault) => { post({ type: 'fault', ...fault }) }
  try {
    // Inside: a guest that cannot be made (no memory) still has to say so, or its thread never ends.
    const run: Run = { ...message, info: infoOfThread(message.info), libraries: message.libraries.map((library) => ({ ...library, info: infoOfThread(library.info) })) }
    guest = createGuest(run, run.ringByMessage === true ? () => { post({ type: 'call' }) } : () => {}, wasm)
    // A program may be over before a thread it started has a Worker: to make its instance would hold up those that go on.
    if ((guest.channel.flags & Flag.END) !== 0) {
      if (waits) keptStacks.left()
      post({ type: 'idle', unused: true })
      return
    }
    await runToEnd(guest, tell)
  } catch (error) {
    if (guest?.left !== true) {
      let crash = error instanceof Crash ? error : undefined
      const thrown = crash?.trapped ?? error
      const failure = (guest?.failure ?? thrown) as Partial<Error>
      trap = { message: String(failure?.message ?? thrown), stack: String(failure?.stack ?? '') }
      // A trap before the program was entered (a library's constructor) has had no handler's turn yet.
      if (crash === undefined && guest !== undefined && ownFault(guest, error)) crash = new Crash(error, crashed(guest, error, tell) ?? SIGSEGV)
      if (crash !== undefined && guest !== undefined) {
        trap.signal = crash.signal
        trap.stack += castHint(trap.message, guest.run.info)
      }
      // The handler ended the program: that end stands.
      if (hasLeft(guest)) trap = undefined
    }
  }
  if (guest !== undefined) madeContexts(guest)?.leave()
  if (waits) keptStacks.left()
  post(trap === undefined ? { type: 'idle' } : { type: 'idle', trap })
}
