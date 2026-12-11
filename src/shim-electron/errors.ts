// One error type for every API this package refuses or cannot yet back, so a
// porting developer's catch block sees a named reason instead of a generic
// TypeError from a missing property. See README.md's Design notes for why a
// single closed reason union, rather than one class per refusal, was chosen.

/** Closed union: every reason this shim ever declines to do something. */
export type ElectronShimReason =
  /**
   * What a tab cannot do: a member whose support row says it throws or rejects, a later window with no page listed
   * for it, a load the tab cannot make, a quit, a dialog that would block, `shell.openPath` and its siblings.
   */
  | 'desktop-shell'
  /** A folder of the person's computer, which Orivon gives an app no route to. No member of this version refuses with it. */
  | 'ambient-fs'
  /** What `orivon.*` does not offer in the form Electron's member has: the synchronous `safeStorage` calls, and a decrypted value that is not text. */
  | 'not-built'
  /**
   * Called before the app can answer: `utilityProcess.fork` before `ready`, and, in a page with no main, a member that
   * answers from the manifest before the manifest has arrived.
   */
  | 'not-ready'
  /** Anything else this package does not implement at all. */
  | 'unimplemented'
  /** Called in a way real Electron itself rejects (e.g. a duplicate `ipcMain.handle`). */
  | 'invalid-usage'

export class ElectronShimError extends Error {
  readonly api: string
  readonly reason: ElectronShimReason

  constructor (api: string, reason: ElectronShimReason, message: string) {
    super(message)
    this.name = 'ElectronShimError'
    this.api = api
    this.reason = reason
  }
}

/** Builds (does not throw) an ElectronShimError -- callers write `throw refuse(...)` so a function's return type can stay `never` at the call site. */
export function refuse (api: string, reason: ElectronShimReason, message: string): ElectronShimError {
  return new ElectronShimError(api, reason, message)
}
