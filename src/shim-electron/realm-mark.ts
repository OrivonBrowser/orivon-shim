// What was done to a window's global. A frame keeps one `window` object from one document to the next, so a table keyed
// by it takes the next page for the one before. A property of the global goes with what was defined beside it, so it
// says whether that is still there.

export function markOf<T> (realm: object, key: symbol): T | undefined {
  return Object.getOwnPropertyDescriptor(realm, key)?.value as T | undefined
}

export function setMark (realm: object, key: symbol, value: unknown = true): void {
  // An ordinary property: nothing here is locked against the page.
  ;(realm as Record<symbol, unknown>)[key] = value
}

/** Whether the window of `realm` is gone: its frame was taken out of the page, and no document of it runs again. */
export const isGone = (realm: object): boolean => (realm as { closed?: unknown }).closed === true

/** Takes out of `pages` those of windows that are gone, so that what was kept of them can be let go. */
export function dropGone<T> (pages: T[], realmOf: (page: T) => object, dropped?: (page: T) => void): void {
  for (let at = pages.length - 1; at >= 0; at--) {
    const page = pages[at] as T
    if (!isGone(realmOf(page))) continue
    pages.splice(at, 1)
    dropped?.(page)
  }
}
