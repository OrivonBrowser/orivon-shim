// `require` in an isolated frame's document (`isolated-agent.ts`), for a `data:` page of a window whose `webPreferences`
// give its page Node: `ipcRenderer`, joined to main over the frame's own port, and nothing else. The document has an
// origin of its own, so there is no Node to give it: every other module, and every other member of `electron`, refuses by
// name. The tab hears these messages only from a frame it opened for such a window (`isolated-page.ts`), whatever the
// page writes on its port.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { copyPacket, NOT_CLONED } from './ipc-copy.js'
import type { FromFrame } from './isolated-channel.js'
import type { IpcRendererEvent, IpcRendererLike, RealmGlobal } from './seams.js'
import { refusingProxy } from './unimplemented.js'

/** The agent's end of the frame's port. */
export interface IsolatedLink {
  readonly tell: (message: FromFrame, transfer?: Transferable[]) => void
  /** Sends the message `make` gives for a new id, and answers what the tab answers that id with. */
  readonly ask: (make: (id: number) => FromFrame) => Promise<unknown>
}

export interface IsolatedNode {
  /** The page's `require`. */
  readonly require: (name: unknown) => unknown
  /** A message of main's arrived. */
  readonly heard: (channel: string, args: readonly unknown[], ports: readonly MessagePort[]) => void
}

/** The page's side of `electron` in Electron, beside `ipcRenderer`. */
const REFUSED = ['clipboard', 'contextBridge', 'crashReporter', 'nativeImage', 'shell', 'webFrame', 'webUtils']
const WHY = 'a page of a data: address runs apart from the app, and of Electron and Node it has ipcRenderer alone. Ask main for the rest, or load a page the build lists.'

export function createIsolatedNode (view: RealmGlobal, { tell, ask }: IsolatedLink): IsolatedNode {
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
      throw refuse(`require('${String(name)}')`, 'desktop-shell', WHY)
    },
    heard: (channel, args, ports) => {
      const event: IpcRendererEvent = { sender: ipcRenderer, ports }
      ipcRenderer.emit(channel, event, ...args)
    }
  }
}
