// A `webContents` as small as the seam allows, for the tests of `ipc.ts`. It joins the bus from its own constructor,
// as the window model's does, and its address is a field a test moves to show the bus reads it at delivery.

import { EventEmitter } from '../../emitter.js'
import { createIpcBus, type ElectronIpcRenderer, type IpcSideWithPorts } from '../../ipc.js'
import type { IpcBus, IpcMainLike, RealmGlobal, RuntimeEnv, SenderFrame, WebContentsLike } from '../../seams.js'
import { fakeEnv, manualTasks } from './seam-fakes.js'

export class Contents extends EventEmitter implements WebContentsLike {
  readonly id: number
  url: string
  readonly mainFrame: SenderFrame
  readonly side: IpcSideWithPorts
  readonly ipc: IpcMainLike
  readonly ipcRenderer: ElectronIpcRenderer

  constructor (bus: IpcBus, id: number, url: string, realm?: () => RealmGlobal | undefined) {
    super()
    this.id = id
    this.url = url
    this.mainFrame = frameOf(this)
    this.side = bus.join(this, realm) as IpcSideWithPorts
    this.ipc = this.side.ipc
    this.ipcRenderer = this.side.ipcRenderer
  }

  getURL (): string { return this.url }
  send (channel: string, ...args: unknown[]): void { this.side.send(channel, ...args) }
  setWindowOpenHandler (): void {}
  async loadURL (): Promise<void> {}
  async loadFile (): Promise<void> {}
}

/** Its `mainFrame`: the address read at each access, and ids told apart from the window's own. */
function frameOf (contents: Contents): SenderFrame {
  return { get url () { return contents.url }, routingId: contents.id + 10, processId: contents.id + 100 }
}

/** A bus over a fake env, with the tab's `webContents` joined and open. `given` replaces members of the env. */
export function busWithTab (given: Partial<RuntimeEnv> = {}, realm?: () => RealmGlobal | undefined): {
  tasks: ReturnType<typeof manualTasks>
  log: string[]
  env: ReturnType<typeof fakeEnv>
  bus: IpcBus
  tab: Contents
} {
  const tasks = manualTasks()
  const log: string[] = []
  const env = fakeEnv(tasks, log, given)
  const bus = createIpcBus(env)
  const tab = new Contents(bus, 1, 'app://bundle/index.html#/home', realm)
  tab.side.open()
  return { tasks, log, env, bus, tab }
}
