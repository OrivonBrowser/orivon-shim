// The browser's `orivon.net` (dials and a server), `orivon.fetch` and file streams, as a test's tab has them: made in the tab's realm, and
// refusing what the browser refuses where a value of another realm is not what it takes.
//
// The browser builds these in the tab's main world and checks the page's values with that world's own classes:
// - a dial's `signal` must be an `AbortSignal` of that realm, or the call fails `invalid` ("signal must be an
//   AbortSignal"); a signal that is aborted already fails it `closed`, one that aborts while it dials ends the dial, and
//   its listener is removed when the call ends;
// - `orivon.fetch` takes a `signal` of that realm by the brand check of `AbortSignal.prototype.aborted`; the test DOM
//   keeps `aborted` on the instance, so `instanceof` stands for it here;
// - a file stream writes `Uint8Array` chunks of that realm, and refuses any other value `invalid`.
// An `AbortSignal` that is another realm's, or a Proxy standing for one, is neither.
//
// The script runs in the tab's window after `TAB_ORIVON`, so every class below is the tab's. It listens on two
// loopback ports: `ECHO` answers each write with `echo:` and the bytes written; `HOLD` never answers a dial, which then
// ends only when its signal aborts. `listen` takes any port, and `loopback.accept(port)` hands that server a socket of
// `ECHO`'s kind. A host that is not loopback is refused `denied`, a loopback port nobody listens
// on `unreachable`. `window.loopback.dials` records every dial as the tab's code saw it: its host, port and `secure`,
// `atCall` (the signal's `aborted` and `reason` when the call arrived), `ended` (the reason, once the signal ended the
// dial) and `listening` (the dial's listener is on the signal). `written` holds what each file stream wrote, by path.

/** The loopback port that answers, and the one whose dial hangs until it is abandoned. */
export const ECHO = 4001
export const HOLD = 4002

export const BROWSER_NET = `(() => {
  const ECHO = ${String(ECHO)}
  const HOLD = ${String(HOLD)}
  const loopback = { dials: [], written: new Map() }
  window.loopback = loopback
  const fail = (code, message, platformCode) => {
    const error = new Error(message)
    error.name = 'OrivonError'
    error.code = code
    if (platformCode !== undefined) error.platformCode = platformCode
    return error
  }
  const bytesOf = (text) => Uint8Array.from(Array.from(text, (letter) => letter.charCodeAt(0)))
  const socketOf = (host, port, secure) => {
    let incoming
    let ended = false
    let finish
    const closed = new Promise((resolve) => { finish = resolve })
    const readable = new ReadableStream({ start (controller) { incoming = controller } })
    const end = () => { if (!ended) { ended = true; incoming.close(); finish() } }
    const writable = new WritableStream({
      write (chunk) {
        if (!(chunk instanceof Uint8Array)) throw fail('invalid', 'orivon: a socket stream writes Uint8Array chunks')
        const answer = new Uint8Array(5 + chunk.length)
        answer.set(bytesOf('echo:'))
        answer.set(chunk, 5)
        incoming.enqueue(answer)
      },
      close () { end() }
    })
    return Object.freeze({
      id: 'loopback-socket', remoteAddress: host, remotePort: port, localAddress: '127.0.0.1', localPort: 50000 + port,
      ...(secure ? { authorized: true, alpnProtocol: false, peerCertificate: null } : {}),
      readable, writable, closed,
      close: async () => { end() },
      setNoDelay: async () => {},
      setKeepAlive: async () => {}
    })
  }
  const dial = async (opts, secure) => {
    const { signal, ...rest } = typeof opts === 'object' && opts !== null ? opts : {}
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw fail('invalid', 'orivon: signal must be an AbortSignal')
    const record = {
      host: rest.host, port: rest.port, secure,
      atCall: signal === undefined ? null : { aborted: signal.aborted, reason: signal.reason },
      ended: null, listening: false
    }
    loopback.dials.push(record)
    if (signal !== undefined && signal.aborted === true) throw fail('closed', 'orivon: the connection attempt was aborted before it began')
    if (rest.host !== '127.0.0.1' && rest.host !== 'localhost') throw fail('denied', 'orivon: refused a connection to ' + rest.host + ' (the connection was not authorised)')
    let hook = () => {}
    try {
      if (rest.port === HOLD) {
        await new Promise((resolve, reject) => {
          if (signal === undefined) return
          hook = () => { record.ended = { reason: signal.reason }; reject(fail('closed', 'orivon: the connection attempt was abandoned')) }
          signal.addEventListener('abort', hook, { once: true })
          record.listening = true
        })
      }
      if (rest.port !== ECHO) throw fail('unreachable', 'orivon: nothing listens on ' + String(rest.port), 'ECONNREFUSED')
      return socketOf(rest.host, rest.port, secure)
    } finally {
      if (signal !== undefined) signal.removeEventListener('abort', hook)
      record.listening = false
    }
  }
  // A server: its connections stream hands the page each socket that loopback.accept(port) makes, as the browser's does.
  const accepting = new Map()
  loopback.accept = (port) => { accepting.get(port).enqueue(socketOf('127.0.0.1', 50001, false)) }
  const listen = async (opts) => {
    let controller
    let finish
    const closed = new Promise((resolve) => { finish = resolve })
    const connections = new ReadableStream({ start (started) { controller = started } }, { highWaterMark: 0 })
    accepting.set(opts.port, controller)
    return Object.freeze({
      id: 'loopback-server', localAddress: '127.0.0.1', localPort: opts.port, connections, closed,
      close: async () => { accepting.delete(opts.port); try { controller.close() } catch {} finish() }
    })
  }
  window.orivon.net = Object.freeze({
    connect: async (opts) => await dial(opts, false),
    connectSecure: async (opts) => await dial(opts, true),
    listen
  })
  window.orivon.fetch = async (input, init) => {
    const signal = init === undefined ? undefined : init.signal
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw fail('invalid', 'orivon.fetch: signal must be an AbortSignal')
    if (signal !== undefined && signal.aborted) throw fail('closed', 'orivon.fetch: the read was aborted before it began')
    return new Response('fetched ' + input, { status: 200 })
  }
  window.orivon.fs.open = async (path) => {
    const bytes = []
    loopback.written.set(path, bytes)
    return Object.freeze({
      id: 'file', name: path,
      writable: () => new WritableStream({
        write (chunk) {
          if (!(chunk instanceof Uint8Array)) throw fail('invalid', 'orivon: a file stream writes Uint8Array chunks')
          for (const byte of chunk) bytes.push(byte)
        }
      }),
      close: async () => {}
    })
  }
})()`
