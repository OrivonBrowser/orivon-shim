// `netLog` of the real Electron: what it refuses, the parts of the file a reader reads, and the events of a plain
// request, a redirect, a refused connection and a server whose certificate is not trusted. The server's key is made by
// `openssl` for the run.
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const attempt = async (run) => {
  try {
    const value = await run()
    return value === undefined ? 'resolves' : value
  } catch (error) {
    return [error.constructor.name, error.message]
  }
}

module.exports = async (electron) => {
  const { app, netLog, session } = electron
  session.defaultSession.setSpellCheckerEnabled(false)
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'net-log-'))
  const at = (name) => path.join(folder, name)
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('key'), '-out', at('cert'), '-days', '2', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
  const listen = async (server) => {
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    return server.address().port
  }
  const plain = http.createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/plain' })
      response.end()
      return
    }
    response.setHeader('set-cookie', 'a=SECRET')
    response.end('hello')
  })
  const secure = https.createServer({ key: fs.readFileSync(at('key')), cert: fs.readFileSync(at('cert')) }, (request, response) => { response.end() })
  const gone = net.createServer()
  const gonePort = await listen(gone)
  await new Promise((resolve) => { gone.close(resolve) })
  const port = await listen(plain)
  const securePort = await listen(secure)
  const get = (url) => new Promise((resolve) => {
    const request = electron.net.request(url)
    request.setHeader('Authorization', 'Bearer SECRET')
    request.on('response', (response) => { response.on('data', () => {}); response.on('end', resolve) })
    request.on('error', resolve)
    request.end()
  })
  const value = { errors: {} }
  value.errors.stopIdle = await attempt(() => netLog.stopLogging())
  value.errors.noPath = await attempt(() => netLog.startLogging())
  value.errors.emptyPath = await attempt(() => netLog.startLogging(''))
  value.errors.captureMode = await attempt(() => netLog.startLogging(at('x'), { captureMode: 'nope' }))
  value.errors.maxFileSize = await attempt(() => netLog.startLogging(at('x'), { maxFileSize: 'x' }))
  value.errors.noFolder = await attempt(() => netLog.startLogging('/nonexistent/dir/x'))
  value.currentlyLoggingPath = typeof netLog.currentlyLoggingPath
  await netLog.startLogging(at('log'), { captureMode: 'everything' })
  value.errors.twice = await attempt(() => netLog.startLogging(at('y')))
  const addresses = { plain: `http://127.0.0.1:${port}/plain`, redirect: `http://127.0.0.1:${port}/redirect`, refused: `http://127.0.0.1:${gonePort}/refused`, untrusted: `https://127.0.0.1:${securePort}/untrusted` }
  for (const url of Object.values(addresses)) await get(url)
  await netLog.stopLogging()
  const log = JSON.parse(fs.readFileSync(at('log'), 'utf8'))
  const types = Object.fromEntries(Object.entries(log.constants.logEventTypes).map(([name, number]) => [number, name]))
  value.top = Object.keys(log)
  value.netError = Object.fromEntries(['ERR_FAILED', 'ERR_ABORTED', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_REFUSED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_TIMED_OUT', 'ERR_CERT_COMMON_NAME_INVALID', 'ERR_CERT_DATE_INVALID', 'ERR_CERT_AUTHORITY_INVALID'].map((name) => [name, log.constants.netError[name]]))
  // The events the shim writes too, in Chromium's order, for each request.
  const shared = /^(REQUEST_ALIVE|URL_REQUEST_START_JOB|URL_REQUEST_REDIRECTED|HTTP_TRANSACTION_SEND_REQUEST|HTTP_TRANSACTION_SEND_REQUEST_HEADERS|HTTP_TRANSACTION_READ_HEADERS|HTTP_TRANSACTION_READ_RESPONSE_HEADERS|URL_REQUEST_JOB_FILTERED_BYTES_READ)$/
  value.requests = {}
  for (const [name, url] of Object.entries(addresses)) {
    const source = log.events.find((event) => event.params?.url === url && types[event.type] === 'REQUEST_ALIVE').source.id
    value.requests[name] = log.events.filter((event) => event.source.id === source && shared.test(types[event.type])).map((event) =>
      `${types[event.type]}:${event.phase}${event.params?.net_error === undefined ? '' : ` ${event.params.net_error}`}${event.params?.location === undefined ? '' : ' location'}${event.params?.bytes === undefined ? '' : ' bytes'}`)
  }
  plain.close()
  secure.close()
  fs.rmSync(folder, { recursive: true, force: true })
  return value
}
