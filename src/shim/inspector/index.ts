// `inspector` module target (module-map.ts). A page has no DevTools protocol to open or reach, so what the module
// answers is what holds with no inspector active: `url()` is `undefined`, `close()` does nothing and
// `waitForDebugger()` says the inspector is not active. `open()` is refused: a debugging port would hand the page to
// whoever connects to it. A `Session` is served by the page itself (session.ts, backend.ts), and `console`,
// `Network` and `NetworkResources` deliver to the sessions that enabled the matching domain.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { broadcast } from './backend.js'
import { inspectorConsole } from './console.js'
import { Session } from './session.js'

/** The ports Node's `open` takes: a number that is a uint32 must fit 16 bits, anything else it does not check. */
function checkPort (port: unknown): void {
  if (typeof port === 'number' && port >>> 0 === port && port > 65535) throw outOfRangeError('port', '>= 0 && <= 65535', port)
}

/** Activates the inspector on a host and port. A page refuses: the port would be open to whoever can reach it. */
export function open (port?: number, host?: string, wait?: boolean): never {
  checkPort(port)
  void host
  void wait
  throw refuseShim('inspector.open', 'excluded',
    'inspector.open() opens a debugging port, and a page that opened one would hand itself, with everything the person ' +
    'granted it, to whoever connects. Node does open it on the host and port asked for; this shim never does.')
}

/** Deactivates the inspector: nothing is open, so nothing happens. */
export function close (): void {}

/** The URL of the active inspector: `undefined`, as in a Node with none open. */
export function url (): string | undefined {
  return undefined
}

/** Blocks until a client has sent `Runtime.runIfWaitingForDebugger`: there is no inspector to wait for. */
export function waitForDebugger (): never {
  throw codedError(Error, 'ERR_INSPECTOR_NOT_ACTIVE', 'Inspector is not active')
}

// The names Node's functions have: a bundler renames a binding that collides with another module's (`open4`) and a minifier
// renames every one, but neither touches the value of a property.
Object.defineProperty(open, 'name', { value: 'inspectorOpen', configurable: true })
Object.defineProperty(close, 'name', { value: '_debugEnd', configurable: true })
Object.defineProperty(url, 'name', { value: 'url', configurable: true })
Object.defineProperty(waitForDebugger, 'name', { value: 'inspectorWaitForDebugger', configurable: true })

function broadcastToFrontend (eventName: string, params: unknown = {}): void {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw invalidArgType('params', 'of type object', params)
  broadcast('network', eventName, params)
}

export const Network = {
  requestWillBeSent: (params?: unknown) => { broadcastToFrontend('Network.requestWillBeSent', params) },
  responseReceived: (params?: unknown) => { broadcastToFrontend('Network.responseReceived', params) },
  loadingFinished: (params?: unknown) => { broadcastToFrontend('Network.loadingFinished', params) },
  loadingFailed: (params?: unknown) => { broadcastToFrontend('Network.loadingFailed', params) },
  dataSent: (params?: unknown) => { broadcastToFrontend('Network.dataSent', params) },
  dataReceived: (params?: unknown) => { broadcastToFrontend('Network.dataReceived', params) },
  webSocketCreated: (params?: unknown) => { broadcastToFrontend('Network.webSocketCreated', params) },
  webSocketClosed: (params?: unknown) => { broadcastToFrontend('Network.webSocketClosed', params) },
  webSocketHandshakeResponseReceived: (params?: unknown) => { broadcastToFrontend('Network.webSocketHandshakeResponseReceived', params) }
}

export const NetworkResources = {
  /** Registers a resource for the inspector. Node answers a process started without the flag with this warning and does nothing. */
  put: (url?: unknown, data?: unknown): void => {
    void url
    void data
    globalThis.process.emitWarning('The --experimental-inspector-network-resource option is not enabled. Please enable it to use the putNetworkResource function')
  }
}

export { Session, inspectorConsole as console }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/inspector.js'

const inspectorExports = nodeModule('inspector', { open, close, url, waitForDebugger, console: inspectorConsole, Session, Network, NetworkResources })
registerBuiltin('inspector', inspectorExports)

export default inspectorExports
