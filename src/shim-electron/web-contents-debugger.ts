// `webContents.debugger`: the DevTools protocol of a page, as far as a page in a tab can carry it out.
//
// The protocol is the browser's, and a page has no client of it. `attach` and `detach` keep whether the app holds the
// debugger, as Electron's do, and `sendCommand` carries out the one kind of command a frame of the tab can:
// `Emulation.setDeviceMetricsOverride` lays the page of a view out at `width` by `height`, which its `innerWidth` and
// `innerHeight` then read, until `Emulation.clearDeviceMetricsOverride` gives it back its bounds. The override's other
// fields (`deviceScaleFactor`, `mobile`, the screen's size, position and orientation) are not applied: the page reads
// the tab's own. Every other method, and either on a page that is not a view's, rejects with an error that names it.
// `message` never fires; `detach` fires, with `target closed`, when the page is closed while the debugger is attached.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'

/** The size a page is laid out at, or `undefined` for its bounds. */
export type Emulated = { readonly width: number, readonly height: number } | undefined

export interface DebuggerDeps {
  /** Lays the page out at a size, or back at its bounds: a view's page. A page that is not a view's has none. */
  readonly emulate?: ((size: Emulated) => void) | undefined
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

/** The debugger of one page, and what its `webContents` calls as the page is closed. */
export function createDebugger (deps: DebuggerDeps): { readonly debugger: ElectronDebugger, readonly closed: () => void } {
  let attached = false

  class Debugger extends EventEmitter implements ElectronDebugger {
    attach (_protocolVersion?: string): void {
      if (attached) throw refuse(`${API}.attach`, 'invalid-usage', 'a debugger is already attached to this webContents.')
      attached = true
    }

    isAttached (): boolean { return attached }

    detach (): void { attached = false }

    async sendCommand (method: string, commandParams?: unknown, _sessionId?: string): Promise<unknown> {
      const name = String(method)
      if (!attached) throw refuse(`${API}.sendCommand`, 'invalid-usage', `'${name}' was sent to a debugger that is not attached: call attach() first.`)
      const { emulate } = deps
      if (emulate !== undefined && name === 'Emulation.setDeviceMetricsOverride') {
        const { width, height } = (typeof commandParams === 'object' && commandParams !== null ? commandParams : {}) as { width?: unknown, height?: unknown }
        const size = { width: side(width), height: side(height) }
        emulate(size.width === 0 && size.height === 0 ? undefined : size)
        return {}
      }
      if (emulate !== undefined && name === 'Emulation.clearDeviceMetricsOverride') {
        emulate(undefined)
        return {}
      }
      throw refuse(`${API}.sendCommand`, 'desktop-shell',
        `'${name}' is a command of the browser's DevTools protocol, which a page in a tab has no client of. A view's page carries out ` +
        'Emulation.setDeviceMetricsOverride (its width and height) and Emulation.clearDeviceMetricsOverride, and no other.')
    }
  }

  const made = new Debugger()
  return {
    debugger: made,
    closed: () => {
      if (!attached) return
      attached = false
      made.emit('detach', { defaultPrevented: false, preventDefault: () => {} }, 'target closed')
    }
  }
}
