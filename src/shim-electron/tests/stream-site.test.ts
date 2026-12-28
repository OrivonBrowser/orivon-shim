// A server's answer that a handler of `protocol` gives back as the stream it came in: still that server's, so never a
// document of the app's own.

import * as stream from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { markStreamSite, streamSiteOf } from '../../shim/other-site.js'
import { sourceOf } from '../answer-source.js'
import { createProtocol, schemeTable } from '../protocol.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

const sourceThrough = async (data: unknown): Promise<unknown> => {
  const protocol = createProtocol()
  protocol.registerStreamProtocol!('app', (_request: unknown, callback: (response: unknown) => void) => { callback({ data }) })
  return sourceOf('app://-/a', await schemeTable(protocol)!.serve(new Request('app://-/a')))
}

describe('a stream another site answered', () => {
  it('is that site\'s whatever name the request gave it', () => {
    const [remote, local] = [new stream.PassThrough(), new stream.PassThrough()]
    markStreamSite(remote, 'http://localhost/a', 'other.test')
    markStreamSite(local, 'http://localhost/a', '127.0.0.1')
    expect([streamSiteOf(remote), streamSiteOf(local)]).toEqual(['http://localhost/a', undefined])
  })

  it('keeps that site through the streams it is piped into, and is not the app\'s as a handler\'s answer', async () => {
    const message = new stream.PassThrough()
    markStreamSite(message, 'https://other.test/a')
    const piped = message.pipe(new stream.PassThrough()).pipe(new stream.PassThrough())
    message.end('<p>x</p>')
    expect(await sourceThrough(piped)).toEqual({ own: false, site: 'https://other.test/a' })
  })

  it('a stream the app made, and one of a server on loopback, are the app\'s', async () => {
    const made = new stream.PassThrough()
    const local = new stream.PassThrough()
    markStreamSite(local, 'http://127.0.0.1:8080/a')
    made.end('x')
    local.end('x')
    expect([await sourceThrough(made), await sourceThrough(local), streamSiteOf(local)]).toEqual([{ own: true }, { own: true }, undefined])
  })

  it('the http client marks what it answers with', async () => {
    const server = await serve((_request, response) => { response.end('<p>x</p>') })
    servers.push(server)
    const { layer } = grantedHttp([`127.0.0.1:${String(server.port)}`])
    const answer = await new Promise<object>((resolve, reject) => {
      // The name the request is made under is another server's; the socket goes to this test's.
      const http = layer.http as unknown as { request: (options: object, answered: (message: object) => void) => { on: (event: string, listener: (error: unknown) => void) => { end: () => void } } }
      http.request({ host: '127.0.0.1', port: server.port, path: '/a', headers: { host: 'other.test' } }, resolve).on('error', reject).end()
    })
    expect(streamSiteOf(answer)).toBe('http://other.test/a')
  })
})
