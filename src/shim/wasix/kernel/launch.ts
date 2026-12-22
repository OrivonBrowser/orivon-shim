// Starts a guest's Worker from the prebuilt guest script (guest.generated.json). A blob: URL needs no bundler support for
// workers and passes a served CSP's `worker-src 'self' blob:`.

import type { GuestWorker } from '../messages.js'
import guest from '../guest.generated.json'

let guestUrl: string | undefined

export function createGuestWorker (): GuestWorker {
  guestUrl ??= URL.createObjectURL(new Blob([guest.source], { type: 'text/javascript' }))
  return new Worker(guestUrl, { type: 'module', name: 'wasix-guest' }) as unknown as GuestWorker
}
