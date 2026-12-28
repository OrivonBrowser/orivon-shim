// What the tab and the page of an isolated frame say to each other (`isolated-page.ts`, `isolated-agent.ts`). The frame's
// origin is its own, so nothing of either realm is reached from the other: these messages, over one `MessagePort`, are all
// there is. The tab takes none of them for more than a page of another site may ask: who asks, and from which origin, is the
// tab's own knowledge.

import type { InputEvent } from './input-events.js'
import type { Paper } from './print-paper.js'

/** On the runtime script's tag in the document of an isolated frame: what its agent starts with (`AgentOptions`, as JSON). */
export const ISOLATED_ATTRIBUTE = 'data-orivon-electron-isolated'

/** The one message to the tab's window, which brings the port: under this name it holds the `key` its agent was started with. */
export const HELLO = 'orivon.electron.isolated'

/** What the page's `process` takes of the tab's: its environment, and the Electron identity where the app has one. */
export interface NodeSeed {
  readonly env: Readonly<Record<string, string>>
  readonly identity: { readonly electron: string, readonly chrome: string } | undefined
}

export interface AgentOptions {
  /** What the agent says its first word with: a document the frame went to by itself does not know it, and gets no port. */
  readonly key: string
  /** What a page given Node starts with (`isolated-ipc.ts`); `undefined` in a page that has none. */
  readonly node: NodeSeed | undefined
  /** The address the app knows the page by. */
  readonly address: string
  /** The page's `Content-Security-Policy` policies: its answer's header's and its own `<meta>` ones (`page-policy.ts`). */
  readonly policies: readonly string[]
  /** `false`: none of its scripts runs. */
  readonly scripts: boolean
  /** The window's session has a proxy: what the frame would send itself, around it, is refused. */
  readonly proxied?: boolean | undefined
}

/** A request of the page, for the tab to send. */
export interface AskedRequest {
  readonly url: string
  readonly method: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly body: ArrayBuffer | undefined
  readonly mode: RequestMode
  readonly credentials: RequestCredentials
  readonly redirect: RequestRedirect
}

/** A script the tab got for the page: its code and the address that answered it, after any redirect. */
export type AskedScript = { readonly code: string, readonly url: string } | false | undefined

/** What a form of the page posts, and the `enctype` it names. */
export interface AskedForm {
  readonly fields: ReadonlyArray<readonly [string, string | File]>
  readonly kind: string
}

/** Its answer. `native`: the tab has nothing to send it with, and the frame's own `fetch` does. */
export type AskedAnswer = { readonly native: true } | {
  readonly native?: undefined
  readonly status: number
  readonly statusText: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly url: string
  readonly redirected: boolean
  readonly type: ResponseType
  readonly body: ReadableStream<Uint8Array> | null
}

/** From the page's `ipcRenderer`, heard only of a page that was given one. `post` comes with the ports it moves; `invoke` waits for an `answer`. */
export type FromRenderer =
  | { readonly say: 'send' | 'post', readonly channel: string, readonly args: readonly unknown[] }
  | { readonly say: 'invoke', readonly id: number, readonly channel: string, readonly args: readonly unknown[] }

/** From the page. `ask` waits for the tab's `answer` of the same id; `stop` ends a request that is under way. */
export type FromFrame =
  | { readonly say: 'dom' | 'painted' | 'loaded' | 'close' | 'printed' | 'reload' | 'pressed' }
  | { readonly say: 'title', readonly title: string, readonly icon: string | undefined, readonly theme: string | undefined }
  | { readonly say: 'hash', readonly hash: string }
  | { readonly say: 'copied', readonly text: string, readonly html: string }
  | { readonly say: 'open', readonly url: string, readonly name: string, readonly features: string }
  | { readonly say: 'go', readonly url: string, readonly posted?: AskedForm | undefined }
  | { readonly say: 'ask', readonly id: number, readonly script: string, readonly integrity?: string | undefined }
  | { readonly say: 'ask', readonly id: number, readonly request: AskedRequest }
  | { readonly say: 'stop', readonly id: number }
  | FromRenderer
  | { readonly say: 'answer', readonly id: number, readonly value?: unknown, readonly error?: unknown }

/** From the tab. `message` is one of `webContents.send`, or of `webContents.postMessage` with the ports it moves. */
export type FromTab =
  | { readonly say: 'run', readonly id: number, readonly code: string }
  | { readonly say: 'copy', readonly id: number, readonly paper: Paper | undefined }
  | { readonly say: 'rule', readonly id: number }
  | { readonly say: 'style', readonly key: number, readonly css: string }
  | { readonly say: 'unstyle', readonly key: number }
  | { readonly say: 'print' | 'focus' | 'again' }
  | { readonly say: 'input', readonly event: InputEvent }
  | { readonly say: 'message', readonly channel: string, readonly args: readonly unknown[] }
  | { readonly say: 'answer', readonly id: number, readonly value?: unknown, readonly error?: unknown }
