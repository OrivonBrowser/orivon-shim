// The http client lifecycle suite (http/tests/client-features.test.ts) against Node's own `stream` in place of the shim's
// (polyfills/stream.ts), for the same reason as net/tests/socket-node-stream.test.ts.

import { vi } from 'vitest'
import { httpLifecycleSuite } from '../../tests/support/http-lifecycle-suite.js'

vi.mock('../../polyfills/stream.js', async () => {
  const nodeStream = await vi.importActual<typeof import('node:stream')>('node:stream')
  return { ...nodeStream, default: nodeStream }
})

httpLifecycleSuite('node:stream, replacing the page stream')
