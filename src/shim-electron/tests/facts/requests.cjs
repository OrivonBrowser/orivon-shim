// What `protocol`, `net` and `session.webRequest` answer: registering twice, the older calls, a handler's response as a
// page's `fetch` and `<img>` see it, and what `net.request` and `net.resolveHost` give.
const http = require('node:http')

module.exports = async ({ net, protocol, session }, { page, wait }) => {
  const failed = (run) => { try { return { returned: run() ?? null } } catch (error) { return { threw: error.message } } }
  const schemes = {
    privilegedAfterReady: failed(() => protocol.registerSchemesAsPrivileged([{ scheme: 'late', privileges: { standard: true } }])),
    handle: failed(() => protocol.handle('app', () => new Response('<p>one', { headers: { 'content-type': 'text/html' } }))),
    handleTwice: failed(() => protocol.handle('app', () => new Response(''))),
    registerTaken: failed(() => protocol.registerStringProtocol('app', (request, callback) => callback('x'))),
    registerFresh: failed(() => protocol.registerStringProtocol('str', (request, callback) => callback({ data: 'hello', mimeType: 'text/plain' }))),
    registerAgain: failed(() => protocol.registerStringProtocol('str', (request, callback) => callback('x'))),
    handled: [protocol.isProtocolHandled('app'), protocol.isProtocolHandled('str'), protocol.isProtocolHandled('none')],
    registered: [protocol.isProtocolRegistered('app'), protocol.isProtocolRegistered('str')],
    intercept: failed(() => protocol.interceptStringProtocol('https', (request, callback) => callback('intercepted'))),
    intercepted: [protocol.isProtocolIntercepted('https'), protocol.isProtocolHandled('https')],
    unintercept: failed(() => protocol.uninterceptProtocol('https')),
    uninterceptAgain: failed(() => protocol.uninterceptProtocol('https')),
    unhandleUnknown: failed(() => protocol.unhandle('none')),
    unregisterUnknown: failed(() => protocol.unregisterProtocol('none'))
  }
  protocol.registerStringProtocol('err', (request, callback) => callback({ error: -6 }))
  protocol.registerStringProtocol('status', (request, callback) => callback({ data: 'no', statusCode: 404 }))
  const read = async (url) => {
    try {
      const response = await net.fetch(url)
      return { status: response.status, type: response.headers.get('content-type'), text: await response.text() }
    } catch (error) { return { rejected: error.message } }
  }
  schemes.fetched = { app: await read('app://x/'), str: await read('str://x/'), err: await read('err://x/'), status: await read('status://x/') }
  schemes.handlerRequest = await new Promise((resolve) => {
    protocol.handle('seen', (request) => {
      resolve({ url: request.url, method: request.method, referrer: request.referrer, headers: [...request.headers.keys()].sort() })
      return new Response('')
    })
    net.fetch('seen://Host/a?b=1#c').catch(() => {})
  })

  const server = http.createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(302, { location: '/echo' }); response.end(); return }
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      response.writeHead(200, ['X-A', '1', 'x-a', '2', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2', 'Content-Type', 'text/plain', 'Age', '1', 'Age', '2'])
      response.end(JSON.stringify({ headers: request.headers, body: Buffer.concat(chunks).toString(), method: request.method }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const request = (options, write) => new Promise((resolve) => {
    const events = []
    const sent = net.request(options)
    let status, headers, data = ''
    const done = () => resolve({ events, status, headers, data: data && JSON.parse(data) })
    for (const name of ['redirect', 'finish', 'abort', 'close']) sent.on(name, (...args) => { events.push(name === 'redirect' ? `redirect ${args[0]} ${args[1]}` : name); if (name === 'close') setTimeout(done, 100) })
    sent.on('error', (error) => { events.push(`error ${error.message}`) })
    sent.on('response', (response) => {
      events.push('response')
      status = response.statusCode
      headers = response.headers
      headers.date = headers.date && 'date'
      response.on('data', (chunk) => { data += chunk })
      response.on('end', () => events.push('end'))
    })
    write(sent)
  })
  const net_ = {
    plain: await request(`${origin}/echo`, (sent) => sent.end()),
    post: await request({ method: 'POST', url: `${origin}/echo`, headers: { 'X-B': 'b' } }, (sent) => { sent.write('one'); sent.end('two') }),
    chunked: await request({ method: 'POST', url: `${origin}/echo` }, (sent) => { sent.chunkedEncoding = true; sent.write('one'); sent.end('two') }),
    follow: await request(`${origin}/redirect`, (sent) => sent.end()),
    error: await request({ url: `${origin}/redirect`, redirect: 'error' }, (sent) => sent.end()),
    manualNotFollowed: await request({ url: `${origin}/redirect`, redirect: 'manual' }, (sent) => sent.end()),
    refused: await request('http://127.0.0.1:1/', (sent) => sent.end()),
    aborted: await request(`${origin}/echo`, (sent) => { sent.end(); sent.abort() })
  }
  const lookup = async (host) => { try { return await net.resolveHost(host) } catch (error) { return { rejected: error.message } } }
  net_.resolveHost = { localhost: await lookup('localhost'), literal: await lookup('127.0.0.1'), missing: await lookup('no.such.host.invalid') }
  net_.badRequest = { noUrl: failed(() => net.request({})), badProtocol: failed(() => net.request('ftp://x/')) }
  server.close()

  const window = await page('<!doctype html><title>fact</title>')
  const run = (code) => window.webContents.executeJavaScript(code, true)
  const image = (src) => run(`new Promise((resolve) => { const image = new Image(); image.onload = () => resolve('load'); image.onerror = () => resolve('error'); image.src = ${JSON.stringify(src)} })`)
  const elements = {
    notFoundImage: await image('status://x/'),
    errorImage: await image('err://x/')
  }
  await wait(10)
  return { schemes, net: net_, elements }
}
