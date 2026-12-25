// `app.importCertificate` and `select-client-certificate` of the real Electron: each result code on Linux, and what a
// server that asks for a certificate gets. The certificates are made by `openssl` for the run.
//
// On Linux an import writes into the certificate store of the home folder. The case runs only in a home made for it,
// which record-electron-facts.ts gives every case.
const https = require('node:https')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

module.exports = async (electron, tools) => {
  const { app, session } = electron
  const home = app.getPath('home')
  if (home !== process.env.ORIVON_FACTS_HOME) throw new Error(`this case writes into the certificate store of ${home}, which was not made for it`)
  session.defaultSession.setSpellCheckerEnabled(false)
  session.defaultSession.setCertificateVerifyProc((request, callback) => { callback(0) })
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'client-certificate-'))
  const at = (name) => path.join(folder, name)
  const openssl = (...args) => { execFileSync('openssl', args, { stdio: 'ignore' }) }
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('ca.key'), '-out', at('ca.pem'), '-days', '2', '-subj', '/CN=test authority')
  for (const [name, subject, usage] of [['server', '/CN=127.0.0.1', 'serverAuth'], ['client', '/C=IT/O=Example Org/CN=test client', 'clientAuth']]) {
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', at(`${name}.key`), '-out', at(`${name}.csr`), '-subj', subject)
    fs.writeFileSync(at(`${name}.ext`), `subjectAltName=IP:127.0.0.1\nextendedKeyUsage=${usage}\n`)
    openssl('x509', '-req', '-in', at(`${name}.csr`), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-out', at(`${name}.pem`), '-days', '2', '-extfile', at(`${name}.ext`))
  }
  openssl('pkcs12', '-export', '-inkey', at('client.key'), '-in', at('client.pem'), '-out', at('client.p12'), '-passout', 'pass:pw')
  fs.writeFileSync(at('junk.p12'), 'junk')
  const importing = (options) => new Promise((resolve) => {
    try { app.importCertificate(options, resolve) } catch (error) { resolve([error.constructor.name, error.message]) }
  })
  // What the server saw of the client: its certificate's name, or `none`. A server that asks refuses a client with
  // no certificate, as Node's does, so it answers no request: it tells why in `tlsClientError`, before the client sees
  // its own error.
  const refusals = new Map()
  const serve = async (asks = true) => {
    const server = https.createServer({ key: fs.readFileSync(at('server.key')), cert: fs.readFileSync(at('server.pem')), requestCert: asks, ca: fs.readFileSync(at('ca.pem')) },
      (request, response) => { response.end(request.socket.getPeerCertificate()?.subject?.CN ?? 'none') })
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const url = `https://127.0.0.1:${server.address().port}/`
    server.on('tlsClientError', (error) => { if (error.code === 'ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE') refusals.set(url, true) })
    return url
  }
  // What a request that failed answers: `none` where its server refused it for bringing no certificate.
  const failed = (url, why) => refusals.get(url) === true ? 'none' : why
  const read = (response, resolve) => {
    let text = ''
    response.on('data', (chunk) => { text += chunk })
    response.on('end', () => { resolve(text) })
  }
  const get = (url) => new Promise((resolve) => {
    refusals.delete(url)
    const request = electron.net.request(url)
    request.on('response', (response) => { read(response, resolve) })
    request.on('error', (error) => { resolve(failed(url, error.message)) })
    request.end()
  })
  const nodeGet = (url) => new Promise((resolve) => {
    refusals.delete(url)
    https.get(url, { ca: fs.readFileSync(at('ca.pem')), agent: false }, (response) => { read(response, resolve) }).on('error', (error) => { resolve(failed(url, error.code)) })
  })
  let asked = 0
  const listen = (listener) => {
    app.removeAllListeners('select-client-certificate')
    app.on('select-client-certificate', (...args) => { asked++; listener(...args) })
  }
  const value = { codes: {} }
  for (const [name, options] of [['wrongPassword', { certificate: at('client.p12'), password: 'no' }], ['noPassword', { certificate: at('client.p12') }], ['missingFile', { certificate: at('nothing'), password: 'pw' }],
    ['badFile', { certificate: at('junk.p12'), password: 'pw' }], ['noPath', { password: 'pw' }], ['noOptions', undefined], ['good', { certificate: at('client.p12'), password: 'pw' }], ['again', { certificate: at('client.p12'), password: 'pw' }]]) {
    value.codes[name] = await importing(options)
  }
  value.nodeHttps = await nodeGet(await serve())
  value.withoutListener = await get(await serve())
  let seen
  listen((event, contents, url, list) => { seen = { contents, url, list } })
  const same = await serve()
  value.listenerThatLetsBe = await get(same)
  value.again = await get(same)
  value.askedForTwoRequests = asked
  value.arguments = { contents: seen.contents, url: seen.url.replace(/\d+$/, 'PORT'), entry: Object.keys(seen.list[0]).sort(), serialNumberIsUpperCase: seen.list[0].serialNumber === seen.list[0].serialNumber.toUpperCase() }
  listen((event, contents, url, list, callback) => { event.preventDefault(); callback(list[0]) })
  value.chosen = await get(await serve())
  listen((event, contents, url, list, callback) => { event.preventDefault(); callback({ ...list[0] }) })
  value.copyChosen = await get(await serve())
  listen((event, contents, url, list, callback) => { event.preventDefault(); callback() })
  const refused = await serve()
  asked = 0
  value.noneChosen = [await get(refused), await get(refused), asked]
  const uncaught = []
  process.on('uncaughtException', (error) => { uncaught.push(error.message) })
  listen(() => { throw new Error('from the listener') })
  value.listenerThatThrows = [await get(await serve()), uncaught]
  listen(() => {})
  asked = 0
  value.serverThatDoesNotAsk = [await get(await serve(false)), asked]
  app.removeAllListeners('select-client-certificate')
  fs.rmSync(folder, { recursive: true, force: true })
  return value
}
