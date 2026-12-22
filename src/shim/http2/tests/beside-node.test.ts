// The shim's `http2` beside Node's, over loopback: each scenario runs with Node on both ends, and then with the shim as the
// client, as the server, and as both. What the scenario reports of the exchange must be the same every time.

import * as nodeHttp2 from 'node:http2'
import * as nodeHttps from 'node:https'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { CERT, KEY } from './support/cert.js'
import { connectSecureViaReal, listenSecureViaReal } from './support/real-tls.js'
import { SCENARIOS } from './support/scenarios.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: { connect: connectViaRealSocket(), listen: listenViaRealSocket(), connectSecure: connectSecureViaReal, listenSecure: listenSecureViaReal }
  }
})

const PAIRS = [
  { name: 'shim client, Node server', client: shim, server: nodeHttp2 },
  { name: 'Node client, shim server', client: nodeHttp2, server: shim },
  { name: 'shim client, shim server', client: shim, server: shim }
] as const

export const context = { cert: CERT, key: KEY, https: nodeHttps }

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  describe(name, () => {
    let expected: unknown
    beforeAll(async () => { expected = await scenario(nodeHttp2 as never, nodeHttp2 as never, context) }, 30_000)
    it.each(PAIRS)('$name', async ({ client, server }) => {
      expect(await scenario(client as never, server as never, context)).toEqual(expected)
    }, 30_000)
  })
}
