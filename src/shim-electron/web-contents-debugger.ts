// `webContents.debugger`: the DevTools protocol of a page, as far as a page in a tab can carry it out.
//
// The protocol is the browser's, and a page has no client of it. `attach` and `detach` keep whether the app holds the
// debugger, as Electron's do, and `sendCommand` carries out the commands the page itself can answer (`cdp/`): code run
// by value, the frame tree, navigation, the requests of `fetch` and `XMLHttpRequest`, the session's cookies, input the
// page hears as a script's, and `Emulation.setDeviceMetricsOverride`, which lays the page of a view out at `width` by
// `height` until `Emulation.clearDeviceMetricsOverride` gives it back its bounds (the override's other fields are not
// applied: the page reads the tab's own). `message` fires for the events of the domains enabled; `detach` fires, with
// `target closed`, when the page is closed while the debugger is attached. Every other method rejects with an error
// that names it.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { inputCommands } from './cdp/input.js'
import { networkCommands } from './cdp/network.js'
import { pageCommands } from './cdp/page.js'
import { runtimeCommands } from './cdp/runtime.js'
import type { CdpEnv, Command, DebuggedContents, Params } from './cdp/types.js'
import type { RealmGlobal } from './seams.js'

/** The size a page is laid out at, or `undefined` for its bounds. */
export type Emulated = { readonly width: number, readonly height: number } | undefined

export interface DebuggerDeps {
  /** Lays the page out at a size, or back at its bounds: a view's page. A page that is not a view's has none. */
  readonly emulate?: ((size: Emulated) => void) | undefined
  readonly contents: DebuggedContents
  /** The realm the page runs in. */
  readonly page: () => RealmGlobal | undefined
}

export interface ElectronDebugger extends EventEmitter {
  attach: (protocolVersion?: string) => void
  isAttached: () => boolean
  detach: () => void
  sendCommand: (method: string, commandParams?: unknown, sessionId?: string) => Promise<unknown>
}

const API = 'webContents.debugger'

/** A whole number of pixels the override names, `0` where it names none (which the protocol reads as no override of that side). */
const side = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0

/** Domains whose `enable` and `disable` have nothing to switch: their commands answer whether or not they are. */
const SWITCHES = ['Runtime', 'Page', 'DOM', 'Log', 'Input', 'Emulation']

export interface Debugging {
  readonly debugger: ElectronDebugger
  /** The page is closed. */
  readonly closed: () => void
  /** A page is about to run its first script. */
  readonly newDocument: () => void
}

/** The debugger of one page, and what its `webContents` calls as the page loads and is closed. */
export function createDebugger (deps: DebuggerDeps): Debugging {
  let attached = false
  let made: ElectronDebugger | undefined
  const env: CdpEnv = {
    contents: deps.contents,
    page: deps.page,
    message: (method, params) => { if (attached) made?.emit('message', { defaultPrevented: false, preventDefault: () => {} }, method, params, '') }
  }
  const page = pageCommands(env)
  const network = networkCommands(env)
  const commands: Record<string, Command> = {
    ...Object.fromEntries(SWITCHES.flatMap((domain) => [[`${domain}.enable`, () => ({})], [`${domain}.disable`, () => ({})]])),
    ...runtimeCommands(env),
    ...page.commands,
    ...network.commands,
    ...inputCommands(env)
  }
  const { emulate } = deps
  if (emulate !== undefined) {
    commands['Emulation.setDeviceMetricsOverride'] = (params) => {
      const size = { width: side(params.width), height: side(params.height) }
      emulate(size.width === 0 && size.height === 0 ? undefined : size)
      return {}
    }
    commands['Emulation.clearDeviceMetricsOverride'] = () => { emulate(undefined); return {} }
  }
  const release = (): void => {
    attached = false
    page.reset()
    network.reset()
  }

  class Debugger extends EventEmitter implements ElectronDebugger {
    attach (_protocolVersion?: string): void {
      if (attached) throw refuse(`${API}.attach`, 'invalid-usage', 'a debugger is already attached to this webContents.')
      attached = true
    }

    isAttached (): boolean { return attached }

    detach (): void { release() }

    async sendCommand (method: string, commandParams?: unknown, _sessionId?: string): Promise<unknown> {
      const name = String(method)
      if (!attached) throw refuse(`${API}.sendCommand`, 'invalid-usage', `'${name}' was sent to a debugger that is not attached: call attach() first.`)
      const command = Object.hasOwn(commands, name) ? commands[name] : undefined
      if (command !== undefined) return await command((typeof commandParams === 'object' && commandParams !== null ? commandParams : {}) as Params)
      throw refuse(`${API}.sendCommand`, 'desktop-shell',
        `'${name}' is a command of the browser's DevTools protocol that a page cannot carry out in a tab. ` +
        'Emulation.setDeviceMetricsOverride is carried out on a view\'s page only.')
    }
  }

  made = new Debugger()
  return {
    debugger: made,
    closed: () => {
      if (!attached) return
      release()
      made?.emit('detach', { defaultPrevented: false, preventDefault: () => {} }, 'target closed')
    },
    newDocument: () => { network.newDocument(); page.newDocument() }
  }
}
