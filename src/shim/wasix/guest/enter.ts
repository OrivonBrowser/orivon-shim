// Runs one thread from its entry to its end: instantiates the module over the shared memory, calls the entry, calls it
// again after a stack was unwound, and tells the kernel when it returns.

import type { Entry, FromGuest } from '../messages.js'
import type { RunMessage } from '../messages.js'
import { instantiateDynamic } from './dynamic/index.js'
import { createGuest } from './guest.js'
import { createLink, importObject } from './link.js'
import type { Guest } from './types.js'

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
function usesContexts (run: RunMessage): boolean {
  return run.info.imports.some((entry) => entry.kind === 'function' && entry.name.startsWith('context_'))
}

async function runToEnd (guest: Guest): Promise<void> {
  const { run, wasm } = guest
  const link = createLink(guest)
  guest.instance = run.info.dynamic === undefined
    ? new wasm.Instance(run.module, importObject(guest, link))
    : await instantiateDynamic(guest, link)
  if (run.entry.kind === 'rewind') guest.onRewind?.(run.entry)

  const { fn, args } = entryCall(guest, run.entry)
  // Without stack switching the contexts calls say so (NOTSUP); the program still runs.
  const { promising } = wasm as unknown as { promising?: (fn: EntryFunction) => EntryFunction }
  const enter = usesContexts(run) && promising !== undefined ? promising(fn) : fn
  for (;;) {
    await enter(...args)
    const unwound = guest.onUnwound
    if (unwound === undefined) break
    guest.onUnwound = undefined
    unwound()
  }
  guest.call('$ended', 0, 0)
}

export async function runGuest (run: RunMessage, post: (message: FromGuest) => void, wasm: typeof WebAssembly): Promise<void> {
  let trap: { message: string, stack: string } | undefined
  let guest: Guest | undefined
  try {
    // Inside: a guest that cannot be made (no memory) still has to say so, or its thread never ends.
    guest = createGuest(run, run.ringByMessage === true ? () => { post({ type: 'call' }) } : () => {}, wasm)
    await runToEnd(guest)
  } catch (error) {
    if (guest?.left !== true) {
      const failure = (guest?.failure ?? error) as Partial<Error>
      trap = { message: String(failure?.message ?? error), stack: String(failure?.stack ?? '') }
    }
  }
  post(trap === undefined ? { type: 'idle' } : { type: 'idle', trap })
}
