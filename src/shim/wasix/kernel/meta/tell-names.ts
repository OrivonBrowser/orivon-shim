// Sends a thread that looks at one name after another of a folder the site ships the rest of its names, beside the answer it asked for (../../names-known.ts).

import { GuestMemory } from '../../../wasi/memory.js'
import { DATA_BYTES } from '../../channel.js'
import { LIFE_MS, namesMessage, PLAIN_PATH, STAT_BYTES, STATX_BYTES } from '../../names-known.js'
import type { Call } from '../types.js'
import type { FullFilestat } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { namesTurn } from '../vfs/seen.js'
import { parentOf } from '../vfs/vfs.js'
import { LINUX_TYPES, writeStatx } from './statbuf.js'

/** The most names of a folder whose `stat` goes with them: more would take the kernel longer to gather than the thread to ask. */
const MOST_STATS = 256

/** What the count was at when a thread last asked about a folder, and when it was told of its names since. */
interface Asked { readonly turn: number, readonly told: number | undefined }
const asked = new WeakMap<object, Map<string, Asked>>()
/** The folders of a thread that are remembered. */
const MOST_FOLDERS = 1024

const buffer = new ArrayBuffer(STATX_BYTES)
const scratch = new GuestMemory()
scratch.bind({ buffer } as WebAssembly.Memory)

function statBytes (stat: FullFilestat): Uint8Array {
  writeStatx(scratch, 0, stat, LINUX_TYPES)
  return new Uint8Array(buffer.slice(0, STAT_BYTES))
}

/** Called where the answer of a `statx` of `path` is known, before it is given: the one call whose answer a thread looks for names in. */
export function tellNames (call: Call, path: string): void {
  const { thread } = call as { readonly thread: Call['thread'] | undefined }
  // A child on its parent's thread (vfork) has a folder and an environment of its own.
  // Only the first program's threads have the count that says whether names hold (kernel.ts).
  if (thread === undefined || call.process.fds.reads === undefined || thread.borrowed !== undefined || !path.startsWith('/') || !PLAIN_PATH.test(path)) return
  const folder = parentOf(path)
  let folders = asked.get(thread)
  if (folders === undefined) asked.set(thread, folders = new Map())
  // Read before the names are: a change in between makes them old.
  const turn = namesTurn.now
  const before = folders.get(folder)
  if (before?.turn === turn && before.told !== undefined && performance.now() - before.told < LIFE_MS) return
  if (folders.size >= MOST_FOLDERS) folders.clear()
  // Most folders are asked about once, and names are of no use to a thread between whose looks something changes: the second look in one turn says that there is more to come.
  const tells = before?.turn === turn
  folders.set(folder, { turn, told: tells ? performance.now() : undefined })
  if (!tells) return
  const known = vfsFor(call.kernel).namesIn(folder, call, MOST_STATS)
  if (known === undefined) return
  const message = namesMessage(turn, folder, known.names.map(({ name, stat }) => ({ name, stat: stat === undefined ? undefined : statBytes(stat) })), DATA_BYTES, known.age)
  if (message !== undefined) thread.channel.carry(message)
}
