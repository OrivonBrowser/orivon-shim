// What one loaded extension is, and what its contexts and the parts of the shim ask of each other.

import type { Toolkit } from '../esm-link.js'
import type { Context } from './hub.js'
import type { ContentScript, ExtensionFiles, ReadManifest } from './manifest.js'
import type { ExtensionStore } from './storage.js'
import type { RealmGlobal } from '../seams.js'

/** A `webContents`, as far as an extension reads and drives one. */
export interface Contents {
  readonly id: number
  readonly session: unknown
  getURL: () => string
  getTitle: () => string
  reload: () => void
  loadURL: (url: string) => Promise<void>
  insertCSS: (css: string) => Promise<string>
  getZoomFactor?: () => number
  setZoomFactor?: (factor: number) => void
  isAudioMuted?: () => boolean
  setAudioMuted?: (muted: boolean) => void
}

/** A page a content script can run in: the top page of a `webContents`, or a frame of one. */
export interface PageTarget {
  readonly realm: RealmGlobal
  readonly contents: Contents
  readonly frameId: number
  readonly url: () => string
}

/** What `chrome.scripting.registerContentScripts` keeps. */
export type Registered = ContentScript & { readonly id: string }

export interface Loaded {
  readonly extension: Readonly<{ id: string, manifest: Record<string, any>, name: string, path: string, url: string, version: string }>
  readonly read: ReadManifest
  readonly store: ExtensionStore
  readonly allowFileAccess: boolean
  readonly session: unknown
  readonly contexts: Set<Context>
  readonly registered: Map<string, Registered>
  /** Messages for this extension's content scripts in other realms; see `inject.ts`. */
  background: Context | undefined
  /** The window of the background, which `getBackgroundPage` answers for a manifest of version 2. */
  backgroundWindow: unknown
  /** `chrome.runtime.reload`: loads the folder again. */
  readonly reload: () => void
  dispose: Array<() => void>
}

export interface ExtensionEnv {
  readonly tab: RealmGlobal
  readonly files: ExtensionFiles
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  /** The runtime's rewrite of a module's text, or `undefined` in a runtime without it. */
  readonly modules: () => Toolkit | undefined
  readonly language: () => string
  /** Every `webContents` of `session`. */
  readonly contentsOf: (session: unknown) => Contents[]
  /** The pages of `contents`, the top one first. */
  readonly pagesOf: (contents: Contents) => PageTarget[]
}
