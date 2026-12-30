// Starts a guest's Worker from the prebuilt guest script (guest.generated.json). A blob: URL needs no bundler support for
// workers and passes a served CSP's `worker-src 'self' blob:`.

import type { FromGuest, GuestWorker } from '../messages.js'
import guest from '../guest.generated.json'

let guestUrl: string | undefined
/** A Worker that loads, or waits, before a kernel asks for it. */
let early: GuestWorker | undefined

/** Those that were ended and are not gone yet. */
const ending = new Set<Promise<unknown>>()
let named = 0

/**
 * Each holds a lock of its own for as long as it runs: nothing else of the browser says when a Worker that was ended is gone, and one
 * whose maker is gone before it may run on for as long as the page does, with its program's memory.
 */
function made (): GuestWorker {
  guestUrl ??= URL.createObjectURL(new Blob([guest.source], { type: 'text/javascript' }))
  const made = new Worker(guestUrl, { type: 'module', name: 'wasix-guest' })
  const worker = made as unknown as GuestWorker
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks
  if (locks === undefined) return worker
  const name = `orivon.wasix.worker.${crypto.randomUUID()}.${String(++named)}`
  worker.postMessage({ type: 'hold', name })
  // One whose script is still on its way holds nothing yet, so it is ended once it has asked for its lock.
  const holds = new Promise<void>((resolve) => {
    made.addEventListener('message', ({ data }: MessageEvent<FromGuest>) => { if (data.type === 'holds') resolve() })
    made.addEventListener('error', () => { resolve() })
  })
  const end = worker.terminate.bind(worker)
  worker.terminate = () => {
    if (worker.ended !== undefined) return
    const gone: Promise<void> = holds.then(async () => {
      end()
      await locks.request(name, () => {})
    }).catch(() => {}).then(() => { ending.delete(gone) })
    worker.ended = gone
    ending.add(gone)
  }
  return worker
}

/** Resolves once every Worker that was ended is gone, or after `most` milliseconds. */
export async function workersGone (most: number): Promise<void> {
  // One made ahead that no kernel came to take.
  early?.terminate()
  early = undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise((resolve) => { timer = setTimeout(resolve, most) })
  await Promise.race([Promise.allSettled([...ending]), late])
  clearTimeout(timer)
}

/** Starts the Worker of the first program's first thread, where a kernel is sure to be made: it loads while the program is still on its way. */
export function startGuestWorker (): void {
  if (early !== undefined) return
  try {
    const worker = early = made()
    // One that fails before a kernel listens to it is none: the next is made in its place, and says what is wrong.
    worker.onerror = (event) => {
      event.preventDefault?.()
      if (early === worker) early = undefined
    }
  } catch {}
}

export function createGuestWorker (): GuestWorker {
  const worker = early ?? made()
  early = undefined
  return worker
}
