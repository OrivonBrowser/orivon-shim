// What the page's open files (page-files.ts) need to hear of the calls made by path. A leaf, so the path calls import it
// without importing the descriptors. Every hook does nothing until page-files.ts installs its own.

export interface PageHooks {
  /** Written bytes not yet on the disk under `path` (everywhere when it is absent) get there before a call reads or replaces them. */
  settle: (path?: string) => void
  /** `path` is about to be removed or renamed over: a file open on it takes what it needs to stay readable. */
  removing: (path: string) => void
  removed: (path: string) => void
  moved: (from: string, to: string) => void
  /** `path` was written by path: what an open file holds of it is stale. */
  written: (path: string) => void
}

export const pageHooks: PageHooks = {
  settle: () => {},
  removing: () => {},
  removed: () => {},
  moved: () => {},
  written: () => {}
}
