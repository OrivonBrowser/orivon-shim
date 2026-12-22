// `require` in an isolated frame's document (`isolated-agent.ts`), for a `data:` page of a window whose `webPreferences`
// give its page Node: `ipcRenderer`, joined to main over the frame's own port, and the modules of Node that need nothing of
// an origin, where the runtime script has given a layer for them (`provideIsolatedNode`). The document has an origin of
// its own, so it has no files, storage or sockets: those modules, and every other member of `electron`, refuse by name.
// The tab hears these messages only from a frame it opened for such a window (`isolated-page.ts`), whatever the page
// writes on its port.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { copyPacket, NOT_CLONED } from './ipc-copy.js'
import type { FromFrame, NodeSeed } from './isolated-channel.js'
import type { IpcRendererEvent, IpcRendererLike, RealmGlobal } from './seams.js'
import { refusingProxy } from './unimplemented.js'

/** The agent's end of the frame's port. */
export interface IsolatedLink {
  readonly tell: (message: FromFrame, transfer?: Transferable[]) => void
  /** Sends the message `make` gives for a new id, and answers what the tab answers that id with. */
  readonly ask: (make: (id: number) => FromFrame) => Promise<unknown>
}

/**
 * Gives `view` Node's globals (`process`, `global`, `Buffer`, the timers) and answers its modules: `undefined` for one
 * the page does not have. The runtime script gives one (`src/shim/bundler/isolated-node.ts`), since this folder holds no
 * polyfills of Node's.
 */
export type IsolatedNodeLayer = (view: RealmGlobal, seed: NodeSeed) => (name: string) => unknown

let layer: IsolatedNodeLayer | undefined

export function provideIsolatedNode (given: IsolatedNodeLayer): void { layer = given }

export interface IsolatedNode {
  /** The page's `require`. */
  readonly require: (name: unknown) => unknown
  /** A message of main's arrived. */
  readonly heard: (channel: string, args: readonly unknown[], ports: readonly MessagePort[]) => void
}

/** The page's side of `electron` in Electron, beside `ipcRenderer`. */
const REFUSED = ['clipboard', 'contextBridge', 'crashReporter', 'nativeImage', 'shell', 'webFrame', 'webUtils']
const WHY = 'a page of a data: address runs apart from the app, in an origin of its own: of Electron it has ipcRenderer alone, and of Node only what needs no files, storage or network. Ask main for the rest, or load a page the build lists.'

export function createIsolatedNode (view: RealmGlobal, { tell, ask }: IsolatedLink, seed: NodeSeed): IsolatedNode {
  const modules = layer?.(view, seed)
  /** What a message holds, refused here, at the send, where Electron refuses it. */
  const copied = (args: readonly unknown[], ports: readonly unknown[] = []): { args: readonly unknown[], ports: Transferable[] } => {
    const packet = copyPacket({ args, ports }, view, view, NOT_CLONED)
    return { args: packet.args, ports: packet.ports as Transferable[] }
  }
  const ipcRenderer: IpcRendererLike = Object.assign(new EventEmitter(), {
    send: (channel: string, ...args: unknown[]): void => { tell({ say: 'send', channel: String(channel), args: copied(args).args }) },
    invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
      const { args: copies } = copied(args)
      return await ask((id) => ({ say: 'invoke', id, channel: String(channel), args: copies }))
    },
    sendSync: (channel: string): never => {
      throw refuse(`ipcRenderer.sendSync('${String(channel)}')`, 'desktop-shell', 'a page of a data: address runs apart from the app and cannot wait for main. Call ipcRenderer.invoke instead.')
    },
    postMessage: (channel: string, message: unknown, transfer: readonly unknown[] = []): void => {
      const packet = copied([message], transfer)
      tell({ say: 'post', channel: String(channel), args: packet.args }, packet.ports)
    },
    sendToHost: (): void => {}
  })
  const refused = REFUSED.map((name) => [name, refusingProxy({}, (member) => refuse(`${name}.${member}`, 'desktop-shell', WHY), 'any')])
  const electron = { ipcRenderer, ...Object.fromEntries(refused) as object }
  return {
    require: (name) => {
      if (/^electron(\/(renderer|common))?$/.test(String(name))) return electron
      const found = modules?.(String(name).replace(/^node:/, ''))
      if (found !== undefined) return found
      throw refuse(`require('${String(name)}')`, 'desktop-shell', WHY)
    },
    heard: (channel, args, ports) => {
      const event: IpcRendererEvent = { sender: ipcRenderer, ports }
      ipcRenderer.emit(channel, event, ...args)
    }
  }
}
