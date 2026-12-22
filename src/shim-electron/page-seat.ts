// A seat that can be given another page: the first window's. Its `webContents` exists before any window does and
// stays the same object wherever the page goes, so everything that reads the page reads it through this seat at
// each use, and anything installed in the page's realm is installed again when `onMove` says the realm changed.

import type { PageSeat } from './window-load.js'

export interface ReplaceableSeat extends PageSeat {
  /** The page is `next`'s from here on. Also called with the seat it already has, after that seat's realm changed. */
  replace (next: PageSeat): void
}

export function createReplaceableSeat (first: PageSeat): ReplaceableSeat {
  let seat = first
  const listeners: Array<() => void> = []
  return {
    get foreign () { return seat.foreign },
    get close () { return seat.close },
    get emulate () { return seat.emulate },
    realm: () => seat.realm(),
    host: () => seat.host(),
    whenHost: async () => await seat.whenHost(),
    window: () => seat.window(),
    accept: (address, options) => { seat.accept(address, options) },
    onMove: (listener) => { listeners.push(listener) },
    replace: (next) => {
      seat = next
      for (const listener of listeners) listener()
    }
  }
}
