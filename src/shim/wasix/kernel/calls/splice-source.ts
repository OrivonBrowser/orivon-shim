// What `splice` takes from a source it first only looks at, and takes afterwards as much as the target took: the rest
// stays where it was, as on Linux.

import { Changes } from '../changes.js'
import { E, fail } from '../errno.js'
import { Socket } from '../sockets/socket.js'
import type { Call, OpenFile } from '../types.js'

export type Peekable = OpenFile & { peek: (call: Call, max: number, dontWait: boolean) => Promise<Uint8Array> }
export const peekable = (file: OpenFile): file is Peekable => typeof (file as Partial<Peekable>).peek === 'function'

/** Answers what a read of `source` would, and leaves it there; undefined for a source that cannot. */
export function lookAt (source: OpenFile): ((call: Call, max: number) => Promise<Uint8Array>) | undefined {
  if (peekable(source)) return async (call, max) => await source.peek(call, max, false)
  if (source instanceof Socket) return async (call, max) => (await source.recv(call, max, { peek: true })).data
  return undefined
}

/** Takes the `count` bytes that were looked at and passed on. */
export async function takeLooked (call: Call, source: OpenFile, count: number): Promise<void> {
  // Somebody else may have read them meanwhile: nothing is waited for.
  while (count > 0 && source.readiness().readable) {
    const got = (await source.read(call, count)).length
    if (got === 0) return
    count -= got
  }
}

class Turn extends Changes {
  held = false
}

const turns = new WeakMap<OpenFile, Turn>()

/** One splice at a time takes from a source, so that two never pass on the same bytes. */
export async function alone<T> (call: Call, source: OpenFile, dontWait: boolean, run: () => Promise<T>): Promise<T> {
  let turn = turns.get(source)
  if (turn === undefined) turns.set(source, turn = new Turn())
  const mine = turn
  await call.wait([mine], () => {
    if (!mine.held) return (mine.held = true)
    if (dontWait) throw fail(E.AGAIN)
    return undefined
  })
  try {
    return await run()
  } finally {
    mine.held = false
    mine.changed()
  }
}
