// What is told as a page of the app is about to run its scripts, and what names a page of its own that a window shows.
// The extensions of a session (`extensions/`) set both; the window model and the frames read them.

import type { PageWindow } from './window-load.js'

type Starting = (contents: never) => void

/** The page an address of the app's own names, to be written into a frame. */
export interface WrittenPage { readonly write: (frame: PageWindow) => Promise<void> }

const starting = new WeakMap<object, Starting>()
const pages = new WeakMap<object, (address: string) => WrittenPage | undefined>()

export function onDocumentStarting<C> (app: object, listener: (contents: C) => void): void {
  starting.set(app, listener as unknown as Starting)
}

export function documentStarting (app: object, contents: object): void {
  starting.get(app)?.(contents as never)
}

export function setWrittenPages (tab: object, read: (address: string) => WrittenPage | undefined): void {
  pages.set(tab, read)
}

export function writtenPage (tab: object, address: string): WrittenPage | undefined {
  return pages.get(tab)?.(address)
}
