// The bytes of a Unix socket whose other end is in another realm of the app: between the socket's two queues and the
// connection the table of local servers made (net/local/bus.ts). Each side waits for room in the next, so a reader that
// stops holds the writer on the other side.

import type { LocalConnection } from '../../../net/local/bus.js'
import type { Waitable } from '../types.js'
import type { Conduit } from '../waiting/conduit.js'

const PIECE = 64 * 1024

/** Settles once `check` holds; it is asked at every change of `sources`. */
async function until (sources: readonly Waitable[], check: () => boolean): Promise<void> {
  if (check()) return
  await new Promise<void>((resolve) => {
    const stops = sources.map((source) => source.onChange(() => {
      if (!check()) return
      for (const stop of stops) stop()
      resolve()
    }))
  })
}

/** Settles once `carried` has, or once nobody took any of what is left in `written` for `graceMs`: a closed socket waits no longer. */
export async function lastBytes (carried: Promise<void>, written: Conduit, graceMs: number): Promise<void> {
  for (let left = -1; written.bytes !== left;) {
    left = written.bytes
    let timer: ReturnType<typeof setTimeout> | undefined
    const over = await Promise.race([carried.then(() => true), new Promise<false>((resolve) => { timer = setTimeout(() => { resolve(false) }, graceMs) })])
    clearTimeout(timer)
    if (over) return
  }
}

/**
 * Carries `written`, what the program writes, to `far`, and what arrives into `read`. Answers a promise that settles once
 * what the program wrote has gone, or its reader has.
 */
export function carry (far: LocalConnection, written: Conduit, read: Conduit): Promise<void> {
  const reader = far.readable.getReader()
  const writer = far.writable.getWriter()

  const outward = (async () => {
    try {
      for (;;) {
        await until([written], () => written.hasInput || written.broken)
        const taken = written.take(PIECE)
        // Who sent it is known without: the other end is this site's. Descriptors were refused before (unix.ts).
        taken?.attached?.drop()
        if (taken === undefined || taken.data.length === 0) break
        await writer.write(taken.data)
      }
      await writer.close()
    } catch {
      written.breakOff()
    }
  })()

  const inward = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (let at = 0; at < value.length && !read.broken;) {
          at += read.put(value.subarray(at))
          if (at < value.length) await until([read, read.budget], () => read.room > 0 || read.broken)
        }
      }
    } catch {
      // A connection that fails has ended.
    }
    // An end that closes says so in a second message right behind: whoever polls finds both at once, as on Linux, or it is a shutdown.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([far.left, new Promise<void>((resolve) => { timer = setTimeout(resolve, 0) })])
    clearTimeout(timer)
    read.end()
  })()

  // The other end closed: nobody reads what is still written.
  void far.left.then(() => { written.breakOff() })
  // Over in both directions, or closed by the program: the other end is told.
  void outward.then(async () => {
    await Promise.race([inward, until([read], () => read.broken)])
    await far.close()
  })
  return outward
}
