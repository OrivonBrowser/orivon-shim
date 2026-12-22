// What the DevTools commands a page can carry out are given (`web-contents-debugger.ts`).

import type { RealmGlobal } from '../seams.js'

/** A command's parameters, as the protocol names them. */
export type Params = Record<string, any>

export type Command = (params: Params) => unknown

export interface DebuggedContents {
  readonly id: number
  getURL (): string
  loadURL (url: string): Promise<void>
  reload (): void
  focus (): void
  setUserAgent (userAgent: string): void
  getUserAgent (): string
  readonly session: unknown
  readonly mainFrame: FrameLike
  readonly navigationHistory: {
    getActiveIndex (): number
    getAllEntries (): ReadonlyArray<{ readonly url: string, readonly title: string }>
    goToIndex (index: number): void
  }
}

export interface FrameLike {
  readonly frameToken: string
  readonly url: string
  readonly name: string
  readonly origin: string
  readonly frames: readonly FrameLike[]
}

export interface CdpEnv {
  readonly contents: DebuggedContents
  /** The realm the page runs in. */
  readonly page: () => RealmGlobal | undefined
  /** Sends a protocol event: `message` of the debugger. */
  readonly message: (method: string, params: object) => void
}
