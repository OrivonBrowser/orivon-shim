'use strict'
// What Node documents of `subprocess.send(message, handle)`, run twice: Node forks this file as a real child, and the
// test runs `child` in a forked Worker and `parent` in the page. `mods` gives the modules the side under test has;
// `client` is always Node's own, the far end of each connection. Each scenario answers what a program observes.

/** The child's half: every handle that arrives is used as the message names. */
function child (proc, mods) {
  const kept = {}
  proc.on('message', (message, handle) => {
    if (message === 'server') {
      kept.server = handle
      handle.on('connection', (socket) => socket.end('child'))
      proc.send({ got: 'server', listening: handle.listening, port: handle.address().port })
    } else if (message === 'close-server') {
      kept.server.close(() => proc.send('server-closed'))
    } else if (message === 'socket') {
      const isSocket = handle instanceof mods.net.Socket
      handle.setEncoding('utf8')
      handle.setTimeout(10000)
      handle.once('data', (data) => handle.end(`got ${data}`))
      const peer = handle.remoteAddress
      handle.on('close', () => proc.send({ closed: isSocket, peer }))
    } else if (message === 'hold') {
      handle.write('held')
      proc.send('holding')
    } else if (message === 'keep') {
      handle.write('child', () => proc.send('child-done'))
    } else if (message === 'back') {
      proc.send('round', handle)
    } else if (message === 'dgram') {
      handle.on('message', (data, from) => handle.send(`child read ${data}`, from.port, from.address))
      proc.send({ got: 'dgram', type: handle.constructor.name, port: handle.address().port })
    } else if (message === 'http') {
      kept.http ??= mods.http.createServer((request, response) => response.end(`served ${request.url}`))
      kept.http.emit('connection', handle)
    } else if (message === 'watch') {
      watch(proc, handle)
    } else if (message === 'watch-server') {
      handle.on('connection', (socket) => watch(proc, socket))
      proc.send({ got: 'server' })
    } else if (message === 'after-end') {
      handle.on('end', () => proc.send('child-saw-end'))
      handle.resume()
      handle.end('answer')
    } else if (message === 'plain') {
      proc.send({ plain: handle === undefined })
    }
  })
  proc.send('ready')
}

/** Reports what a connection the child holds says until it closes, and what a write on it answers then. */
function watch (proc, socket) {
  const events = []
  socket.on('error', (error) => events.push(`error ${error.code}`))
  socket.on('end', () => events.push('end'))
  socket.on('data', () => socket.write('answer'))
  socket.on('close', () => socket.write('later', (error) => proc.send({ events, write: error?.code, destroyed: socket.destroyed })))
}

const next = (emitter, want) => new Promise((resolve) => {
  const listener = (message, handle) => {
    if (!want(message)) return
    emitter.off('message', listener)
    resolve({ message, handle })
  }
  emitter.on('message', listener)
})
/** Sends a request and hands `answered` the connection once the child has answered it. */
const ask = (client, port, answered) => {
  const socket = client.connect(port, '127.0.0.1', () => socket.write('ask'))
  socket.on('error', () => {})
  socket.once('data', () => answered(socket))
}
/** A server only the child accepts on: shared with it, then closed here, so the system hands this process no connection. */
const childOnly = async (forked, net) => {
  const server = net.createServer()
  const port = await listening(server)
  const got = next(forked, (m) => m.got === 'server')
  forked.send('watch-server', server)
  await got
  const closed = new Promise((resolve) => server.close(resolve))
  return { port, closed }
}
const listening = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const read = (client, port, first) => new Promise((resolve) => {
  const socket = client.connect(port, '127.0.0.1')
  let text = ''
  socket.setEncoding('utf8')
  if (first !== undefined) socket.on('connect', () => socket.write(first))
  socket.on('data', (data) => { text += data })
  socket.on('error', () => {})
  socket.on('close', () => resolve(text))
})

const scenarios = {
  async server (forked, { net }, client) {
    const server = net.createServer((socket) => socket.end('parent'))
    const port = await listening(server)
    const got = next(forked, (m) => m.got === 'server')
    forked.send('server', server)
    const told = (await got).message
    const both = new Set()
    // Which of the two the system hands a connection is its own affair: asked until each has answered one.
    for (let at = 0; both.size < 2 && at < 500; at++) both.add(await read(client, port))
    await new Promise((resolve) => server.close(resolve))
    const after = [await read(client, port), await read(client, port)]
    const closed = next(forked, (m) => m === 'server-closed')
    forked.send('close-server')
    await closed
    return { listening: told.listening, samePort: told.port === port, both: [...both].sort(), after }
  },

  async socket (forked, { net }, client) {
    let tell
    // What the parent finds of the socket it sent may come after the child's answer has, so both are waited for.
    const seen = new Promise((resolve) => { tell = resolve })
    const server = net.createServer({ pauseOnConnect: true }, (socket) => {
      const events = []
      for (const event of ['close', 'end', 'data', 'error']) socket.on(event, () => events.push(event))
      let called
      const returned = forked.send('socket', socket, () => { called = true })
      setTimeout(() => {
        socket.write('x', (error) => {
          tell({ returned, called, destroyed: socket.destroyed, address: socket.remoteAddress ?? null, write: error?.code, events: events.filter((e) => e !== 'error') })
        })
      }, 20)
    })
    const port = await listening(server)
    const told = next(forked, (m) => m.closed !== undefined)
    const reply = await read(client, port, 'early')
    const childSide = (await told).message
    await new Promise((resolve) => server.close(resolve))
    return { reply, childSide, ...await seen }
  },

  async keepOpen (forked, { net }, client) {
    const server = net.createServer((socket) => {
      next(forked, (m) => m === 'child-done').then(() => socket.end('parent', () => server.close()))
      forked.send('keep', socket, { keepOpen: true })
    })
    const port = await listening(server)
    return { result: await read(client, port) }
  },

  async back (forked, { net }, client) {
    const server = net.createServer((socket) => {
      next(forked, (m) => m === 'round').then(({ handle }) => handle.end(`back ${handle.remotePort > 0}`))
      forked.send('back', socket)
    })
    const port = await listening(server)
    const result = await read(client, port)
    server.close()
    return { result }
  },

  async dgram (forked, { dgram }, client, clientDgram) {
    const socket = dgram.createSocket('udp4')
    await new Promise((resolve) => socket.bind(0, '127.0.0.1', resolve))
    const port = socket.address().port
    const got = next(forked, (m) => m.got === 'dgram')
    forked.send('dgram', socket)
    const told = (await got).message
    await new Promise((resolve) => socket.close(resolve))
    const far = clientDgram.createSocket('udp4')
    const answer = new Promise((resolve) => far.once('message', (data) => resolve(String(data))))
    await new Promise((resolve) => setTimeout(resolve, 20))
    far.send('ping', port, '127.0.0.1')
    const result = await answer
    far.close()
    return { type: told.type, samePort: told.port === port, result }
  },

  async http (forked, { net }, client) {
    const server = net.createServer({ pauseOnConnect: true }, (socket) => { forked.send('http', socket) })
    const port = await listening(server)
    const reply = await read(client, port, 'GET /path HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n')
    await new Promise((resolve) => server.close(resolve))
    return { status: reply.split('\r\n')[0], body: reply.slice(reply.indexOf('\r\n\r\n') + 4).includes('served /path') }
  },

  async backlog (forked, { net }) {
    const server = net.createServer()
    await listening(server)
    const order = []
    const returned = [forked.send('one', server, () => order.push('one')), forked.send('two', () => order.push('two')), forked.send('three', () => order.push('three'))]
    await new Promise((resolve) => forked.send('plain', () => { order.push('four'); resolve() }))
    const after = forked.send('plain', server)
    server.close()
    return { returned, after, order }
  },

  async refusals (forked) {
    const codes = []
    for (const args of [['m', {}], ['m', 5], ['m', 'x'], ['m', undefined, 5], [undefined], [Symbol('s')]]) {
      try { forked.send(...args); codes.push('sent') } catch (error) { codes.push(`${error.code}: ${error.message.split('.')[0]}`) }
    }
    const got = next(forked, (m) => m.plain !== undefined)
    forked.send('plain', undefined)
    return { codes, plain: (await got).message.plain }
  },

  async reset (forked, { net }, client) {
    const server = net.createServer({ pauseOnConnect: true }, (socket) => forked.send('watch', socket))
    const port = await listening(server)
    const told = next(forked, (m) => m.events !== undefined)
    ask(client, port, (socket) => socket.resetAndDestroy())
    const childSide = (await told).message
    await new Promise((resolve) => server.close(resolve))
    return childSide
  },

  async resetShared (forked, { net }, client) {
    const { port, closed } = await childOnly(forked, net)
    const told = next(forked, (m) => m.events !== undefined)
    ask(client, port, (socket) => socket.resetAndDestroy())
    const childSide = (await told).message
    await closed
    return childSide
  },

  async killedServing (forked, { net }, client) {
    const { port, closed } = await childOnly(forked, net)
    const result = await new Promise((resolve) => {
      ask(client, port, (socket) => {
        socket.on('close', () => resolve('closed'))
        forked.kill()
      })
    })
    await closed
    return { result }
  },

  async portFreed (forked, { net }, client) {
    const server = net.createServer((socket) => socket.end('parent'))
    const port = await listening(server)
    const got = next(forked, (m) => m.got === 'server')
    forked.send('server', server)
    await got
    let answered = true
    for (let at = 0; at < 8; at++) answered &&= ['parent', 'child'].includes(await read(client, port))
    const closed = next(forked, (m) => m === 'server-closed')
    forked.send('close-server')
    await closed
    await new Promise((resolve) => server.close(resolve))
    await new Promise((resolve) => setTimeout(resolve, 200))
    const after = await new Promise((resolve) => {
      const socket = client.connect(port, '127.0.0.1')
      socket.on('error', (error) => resolve(error.code))
      socket.on('connect', () => { socket.destroy(); resolve('still listening') })
    })
    return { answered, after }
  },

  async endThenSent (forked, { net }, client) {
    const server = net.createServer({ allowHalfOpen: true }, (socket) => {
      socket.resume()
      socket.on('end', () => forked.send('after-end', socket))
    })
    const port = await listening(server)
    const saw = next(forked, (m) => m === 'child-saw-end')
    const reply = await new Promise((resolve) => {
      const socket = client.connect({ port, host: '127.0.0.1', allowHalfOpen: true }, () => socket.end('request'))
      let text = ''
      socket.on('data', (data) => { text += data })
      socket.on('end', () => resolve(text))
    })
    await saw
    await new Promise((resolve) => server.close(resolve))
    return { reply }
  },

  async killed (forked, { net }, client) {
    const server = net.createServer((socket) => forked.send('hold', socket))
    const port = await listening(server)
    const holding = next(forked, (m) => m === 'holding')
    const reply = read(client, port)
    await holding
    const count = await new Promise((resolve) => server.getConnections((_, n) => resolve(n)))
    setTimeout(() => forked.kill(), 50)
    const result = await reply
    await new Promise((resolve) => server.close(resolve))
    return { count, result }
  }
}

module.exports = { child, scenarios, next }

if (require.main === module) child(process, { net: require('net'), http: require('http'), dgram: require('dgram') })
