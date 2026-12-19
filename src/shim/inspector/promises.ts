// `inspector/promises` module target: `inspector`, with a `Session` whose `post` returns a promise.

import { promisify } from 'util'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { Network, NetworkResources, Session as CallbackSession, close, console as inspectorConsole, open, url, waitForDebugger } from './index.js'

export class Session extends CallbackSession {}
Session.prototype.post = promisify(CallbackSession.prototype.post) as unknown as typeof CallbackSession.prototype.post

export { Network, NetworkResources, close, inspectorConsole as console, open, url, waitForDebugger }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/inspector-promises.js'

const promisesExports = nodeModule('inspector/promises', { open, close, url, waitForDebugger, console: inspectorConsole, Session, Network, NetworkResources })
registerBuiltin('inspector/promises', promisesExports)

export default promisesExports
