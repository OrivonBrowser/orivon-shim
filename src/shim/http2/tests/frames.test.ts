// The context a stream's callbacks run in, beside Node: the one its request was made in, however the events of two
// streams interleave.

import { AsyncLocalStorage as NodeStorage } from 'node:async_hooks'
import * as nodeHttp2 from 'node:http2'
import { beforeAll, expect, it } from 'vitest'
import { AsyncLocalStorage } from '../../polyfills/async-hooks.js'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

async function storesSeen (module: any, Storage: any): Promise<string[]> {
  const storage = new Storage()
  const server = nodeHttp2.createServer()
  server.on('stream', (stream) => { stream.respond(); stream.end(Buffer.alloc(40_000)) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const session = storage.run('session', () => module.connect(`http://127.0.0.1:${String((server.address() as { port: number }).port)}`))
  const seen = new Set<string>()
  await Promise.all(['a', 'b', 'c'].map(async (id) => await new Promise<void>((resolve) => {
    storage.run(id, () => {
      const stream = session.request()
      const note = (event: string) => () => { seen.add(`${id} ${event} in ${String(storage.getStore())}`) }
      stream.on('response', note('response'))
      stream.on('data', note('data'))
      stream.on('end', note('end'))
      stream.on('close', () => { resolve() })
    })
  })))
  session.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return [...seen].sort()
}

it('runs a stream\'s callbacks in the context of its request, as Node does', async () => {
  const expected = await storesSeen(nodeHttp2, NodeStorage)
  expect(await storesSeen(shim, AsyncLocalStorage)).toEqual(expected)
}, 30_000)
