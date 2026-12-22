// What a server does with bytes behind a request that closes its connection, and with `insecureHTTPParser`, beside Node.

import * as nodeHttp from 'node:http'
import * as nodeNet from 'node:net'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../http.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { listen: listenViaRealSocket() } }
})

const CLOSING = 'GET /1 HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n'
const NEXT = 'GET /2 HTTP/1.1\r\nHost: a\r\n\r\n'
const CONTROL = 'GET /1 HTTP/1.1\r\nHost: a\r\nx-a: \u0001b\r\n\r\n'

async function seen (http: any, request: string, options: object = {}): Promise<unknown> {
  const log: string[] = []
  const server = http.createServer(options, (req: any, res: any) => { log.push(`request ${String(req.url)}`); res.end('ok') })
  server.on('clientError', (error: any, socket: any) => { log.push(`${String(error.code)} ${String(error.message)}`); socket.end() })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const client = nodeNet.connect((server.address() as { port: number }).port, '127.0.0.1')
  client.on('data', () => {})
  client.write(request)
  await new Promise((resolve) => setTimeout(resolve, 100))
  client.destroy()
  server.closeAllConnections()
  server.close()
  return log
}

const CASES: ReadonlyArray<readonly [string, string, object?]> = [
  ['a second request in the same piece', CLOSING + NEXT],
  ['a blank line behind it', `${CLOSING}\r\n`],
  ['the same behind HTTP/1.0', `GET /1 HTTP/1.0\r\n\r\n${NEXT}`],
  ['a control character in a header', CONTROL],
  ['the same with insecureHTTPParser', CONTROL, { insecureHTTPParser: true }]
]

describe('a server, beside Node', () => {
  it.each(CASES)('answers %s as Node does', async (_name, request, options) => {
    expect(await seen(shim, request as string, options as object | undefined)).toEqual(await seen(nodeHttp, request as string, options as object | undefined))
  })
})
