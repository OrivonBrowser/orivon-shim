// Starts a guest's Worker from the prebuilt guest script (guest.generated.json). A blob: URL needs no bundler support for
// workers and passes a served CSP's `worker-src 'self' blob:`.

import type { GuestWorker } from '../messages.js'
import guest from '../guest.generated.json'

let guestUrl: string | undefined
/** A Worker that loads, or waits, before a kernel asks for it. */
let early: GuestWorker | undefined

function made (): GuestWorker {
  guestUrl ??= URL.createObjectURL(new Blob([guest.source], { type: 'text/javascript' }))
  return new Worker(guestUrl, { type: 'module', name: 'wasix-guest' }) as unknown as GuestWorker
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
