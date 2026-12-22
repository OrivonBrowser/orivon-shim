// A seat that can be given another page: the first window's. Its `webContents` exists before any window does and
// stays the same object wherever the page goes, so everything that reads the page reads it through this seat at
// each use, and anything installed in the page's realm is installed again when `onMove` says the realm changed.

import type { ShownListener } from './shown-events.js'
import type { PageSeat } from './window-load.js'

export interface ReplaceableSeat extends PageSeat {
  /** The page is `next`'s from here on. Also called with the seat it already has, after that seat's realm changed. */
  replace (next: PageSeat): void
}

export function createReplaceableSeat (first: PageSeat): ReplaceableSeat {
  let seat = first
  const listeners: Array<() => void> = []
  const leaving: Array<() => void> = []
  const heard: ShownListener[] = []
  const followed = new WeakSet<PageSeat>()
  const follow = (): void => {
    if (followed.has(seat)) return
    followed.add(seat)
    seat.onLeave?.(() => { for (const listener of leaving) listener() })
    const from = seat
    from.onShown?.((name, args) => { if (seat === from) for (const listener of heard) listener(name, args) })
  }
  follow()
  return {
    get foreign () { return seat.foreign },
    get close () { return seat.close },
    get emulate () { return seat.emulate },
    get answered () { return seat.answered },
    get route () { return seat.route },
    get renew () { return seat.renew },
    get reload () { return seat.reload },
    get zoom () { return seat.zoom },
    get paint () { return seat.paint },
    get style () { return seat.style },
    realm: () => seat.realm(),
    host: () => seat.host(),
    whenHost: async () => await seat.whenHost(),
    window: () => seat.window(),
    accept: (address, options) => { seat.accept(address, options) },
    onShown: (listener) => { heard.push(listener) },
    onMove: (listener) => { listeners.push(listener) },
    onLeave: (listener) => { leaving.push(listener) },
    replace: (next) => {
      seat = next
      follow()
      for (const listener of listeners) listener()
    }
  }
}
