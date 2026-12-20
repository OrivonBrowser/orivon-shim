// The shim's own `stream` (polyfills/stream.ts: readable-stream 4 with Node 24's additions) is what a page build gives
// net.Socket, and socket.test.ts runs the lifecycle suite against it. This runs the same suite with the module replaced by
// Node's own `stream`, so a lifecycle that holds under one and not the other shows as a failure here or there.

import { vi } from 'vitest'
import { socketLifecycleSuite } from '../../tests/support/socket-lifecycle-suite.js'

vi.mock('../../polyfills/stream.js', async () => {
  const nodeStream = await vi.importActual<typeof import('node:stream')>('node:stream')
  return { ...nodeStream, default: nodeStream }
})

socketLifecycleSuite('node:stream, replacing the page stream')
