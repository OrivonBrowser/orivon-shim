// The contexts of a thread across fork. A suspended context's stack is the engine's and no child gets a copy of it, so
// before the memory is copied each one is woken, unwound with asyncify and rewound to where it waited (Contexts.freeze);
// the child takes the frames and puts a context's stack back when something first switches to it.

import { context, contextsOf, madeContexts, MAIN, type Context, type Contexts, type Stack } from './contexts.js'
import { keptStacks } from './kept-stacks.js'
import { stackState } from '../reentry.js'
import { signaturesOf, stackPointerOf } from './functions.js'
import type { Guest } from '../types.js'

export interface SavedContext {
  readonly id: number
  readonly slot: number
  readonly started: boolean
  readonly pointer: number
  readonly stack: Stack | undefined
  readonly own: Stack | undefined
  /** Undefined for the context that forks, whose frames travel as the thread's, and for one that never ran. */
  readonly frames: Uint8Array | undefined
}

export interface SavedContexts {
  readonly current: number
  readonly next: number
  readonly allocated: number
  readonly free: readonly Stack[]
  readonly scratch: Stack | undefined
  readonly all: readonly SavedContext[]
}

function taken (contexts: Contexts, target: Context): Promise<Uint8Array | undefined> {
  if (target.frames !== undefined) return Promise.resolve(target.frames)
  if (target.wake === undefined) return Promise.resolve(undefined)
  return new Promise((resolve) => { contexts.freeze(target, resolve) })
}

/** Every context of the thread as a child needs it, undefined when the program has made none. Called with the running stack unwound. */
export function saveContexts (guest: Guest): Promise<SavedContexts> | undefined {
  const contexts = madeContexts(guest)
  if (contexts === undefined) return undefined
  return (async () => {
    const running = contexts.current
    const pointer = stackPointerOf(guest)
    const mine = pointer?.value as number | undefined
    const state = stackState(guest)
    const { handlers } = state
    // The handlers that run are the forking stack's: the others are unwound with none.
    state.handlers = []
    state.busy = true
    const all: SavedContext[] = []
    for (const target of contexts.all.values()) {
      const frames = target.id === running ? undefined : await taken(contexts, target)
      const { slot, started, stack, own } = target
      all.push({ id: Number(target.id), slot, started, pointer: target.pointer, stack, own, frames })
    }
    contexts.current = running
    if (pointer !== undefined && mine !== undefined) pointer.value = mine
    state.handlers = handlers
    state.busy = false
    return { current: Number(running), next: Number(contexts.next), allocated: contexts.allocated, free: [...contexts.free], scratch: contexts.scratch, all }
  })()
}

/**
 * The same contexts in the child, all off the machine. Answers, when the fork was made in another context than the first,
 * what starts that context and resolves once the first is switched to: the thread's entry is not called before.
 */
export function restoreContexts (guest: Guest, saved: SavedContexts): (() => Promise<unknown>) | undefined {
  const contexts = contextsOf(guest)
  contexts.current = BigInt(saved.current)
  contexts.next = BigInt(saved.next)
  contexts.allocated = saved.allocated
  contexts.free.push(...saved.free)
  contexts.scratch = saved.scratch
  contexts.all.clear()
  for (const from of saved.all) {
    const found = from.slot < 0 ? undefined : signaturesOf(guest).of(from.slot)
    const entry = found?.state === 'found' ? found.fn as () => void : undefined
    const made = context(BigInt(from.id), from.slot, entry)
    Object.assign(made, { started: from.started, pointer: from.pointer, stack: from.stack, frames: from.frames })
    contexts.all.set(made.id, made)
    if (made.id !== MAIN) keptStacks.promise(true)
    if (from.own !== undefined) contexts.place(made, from.own)
  }
  if (contexts.current === MAIN) return undefined
  const first = contexts.all.get(MAIN) as Context
  const running = contexts.all.get(contexts.current) as Context
  return () => {
    const reached = contexts.suspend(first)
    void contexts.run(running)
    return reached
  }
}
