// What a WASIX program's Worker asks of the page for the files and folders the person picked (shim-electron/picked-paths.ts):
// the handles live in the page that asked for them, so each call on a path under PICKED_KEY crosses to it, over the child's
// own message channel. A child host relays these as it relays any message.

/** What a path of the site's files starts with when it names a pick: the key of `/orivon/picked`. */
export const PICKED_KEY = 'orivon/picked'

export type PickedOp = 'stat' | 'readdir' | 'mkdir' | 'rm' | 'rename' | 'readFile' | 'writeFile' | 'open' | 'link'
export type PickedHandleOp = 'read' | 'write' | 'stat' | 'truncate' | 'sync' | 'close'

export interface PickedCall {
  readonly type: 'kernel-pick'
  readonly id: number
  /** A call on a path, or on the open file numbered `handle`. */
  readonly op: PickedOp | PickedHandleOp
  readonly handle?: number
  readonly args: readonly unknown[]
}

export interface PickedError {
  readonly message: string
  readonly code?: string
  readonly platformCode?: string
}

export type PickedReply =
  | { readonly type: 'kernel-pick-reply', readonly id: number, readonly value?: unknown, readonly error?: PickedError }
  /** The page is gone, and its picks with it: every call, made or to come, fails as after a pick given back. */
  | { readonly type: 'kernel-picks-gone' }
