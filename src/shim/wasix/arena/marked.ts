// Which programs have the arena from the start. One linked statically without fork says so by the export its library
// brings along with `shmat` and its kind; one with fork takes it later, unless it cannot unwind its stack. One linked to load libraries holds the whole C library, so it exports that whether or not
// it shares: there its own code is read for a call of one of them.

import { type ModuleInfo } from '../module-info.js'
import { callsAny } from '../calls-any.js'
import { Unknown } from '../wasm-code.js'
import { ARENA_ALWAYS, ARENA_LATER, ARENA_MARKER } from './layout.js'

// The `__orivon_` ones are what the headers name: the library reaches the plain ones only through them.
const SHARING = new Set(['shmat', 'shm_open', 'sem_open', '__orivon_shm_open', '__orivon_sem_open'])
export function sharesMemory (bytes: Uint8Array, info: ModuleInfo): boolean {
  const exported = (name: string): boolean => info.exports.some((entry) => entry.name === name)
  if (exported(ARENA_ALWAYS)) return true
  if (info.dynamic === undefined) return exported(ARENA_MARKER) || (exported(ARENA_LATER) && !exported('asyncify_start_unwind'))
  const targets = new Set(info.exports.filter((entry) => entry.kind === 'function' && SHARING.has(entry.name)).map((entry) => entry.index))
  try {
    return callsAny(bytes, targets)
  } catch (error) {
    if (error instanceof Unknown) return false
    throw error
  }
}

const SPAWNS = new Set(['thread-spawn', 'thread_spawn', 'thread_spawn_v2'])
/**
 * A program built with fork that names what shares and can start threads takes the arena before its first thread, by
 * being compiled again while it runs. One that is published is given the arena then, so that no start does that.
 */
export function movesAtFirstThread (info: ModuleInfo): boolean {
  return info.exports.some((entry) => entry.name === ARENA_LATER) && info.imports.some((entry) => SPAWNS.has(entry.name))
}
