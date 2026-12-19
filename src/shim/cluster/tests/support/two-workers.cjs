'use strict'
// One scenario, two runs: Node runs this file as a real cluster of two processes, and the protocol test runs `primary`
// and `worker` against the shim's cluster in one process. What each worker saw is recorded by worker and compared.

/** What a worker does: listens on a port, and answers a ping with what it knows of itself. */
function worker (cluster, net, proc) {
  const server = net.createServer((socket) => { socket.end('hello') })
  server.listen(0, '127.0.0.1')
  proc.on('message', (message) => {
    if (message.cmd !== 'ping') return
    proc.send({
      pong: message.n,
      id: cluster.worker.id,
      state: cluster.worker.state,
      connected: cluster.worker.isConnected(),
      roles: [cluster.isWorker, cluster.isPrimary, cluster.isMaster],
      idLeft: 'NODE_UNIQUE_ID' in proc.env,
      extra: proc.env.EXTRA
    })
  })
}

/** What the primary does: two workers, a ping each, one disconnected and one killed; `done(record)` at the end. */
function primary (cluster, done) {
  // What the cluster says in an order of its own, and what two processes say in whichever order they happen to.
  const global = []
  const either = []
  const byWorker = {}
  const events = (id) => (byWorker[id] ??= [])
  cluster.on('setup', () => { global.push('setup') })
  cluster.on('fork', (w) => { global.push(`fork ${w.id}`) })
  cluster.on('listening', (w, address) => { either.push(`listening ${w.id} ${address.address} ${address.addressType} ${typeof address.port} ${address.port > 0}`) })
  cluster.on('message', (w, message) => { either.push(`message ${w.id} ${message.pong}`) })
  cluster.setupPrimary()
  let listening = 0
  let answered = 0
  let exited = 0
  const workers = [cluster.fork(), cluster.fork({ EXTRA: 'one' })]
  for (const w of workers) {
    const mine = events(w.id)
    mine.push(`created ${w.id} ${w.state} ${w.exitedAfterDisconnect} ${w.isConnected()} ${w.isDead()} ${w instanceof cluster.Worker}`)
    w.on('online', () => { mine.push(`online ${w.state}`) })
    w.on('listening', (address) => {
      mine.push(`listening ${w.state} ${address.address} ${address.addressType}`)
      if (++listening === 2) for (const each of workers) each.send({ cmd: 'ping', n: each.id })
    })
    w.on('message', (message) => {
      mine.push(`message ${JSON.stringify(message)}`)
      if (message.pong === undefined) return
      if (++answered < 2) return
      workers[0].disconnect()
      workers[1].kill()
    })
    w.on('disconnect', () => { mine.push(`disconnect ${w.state} ${w.isConnected()} ${w.exitedAfterDisconnect}`) })
    w.on('exit', (code, signal) => {
      mine.push(`exit ${code} ${signal} ${w.state} ${w.exitedAfterDisconnect} ${w.isDead()}`)
      if (++exited === 2) {
        cluster.disconnect(() => {
          global.push(`disconnected ${Object.keys(cluster.workers).length}`)
          done({ global, either: either.sort(), byWorker })
        })
      }
    })
  }
}

module.exports = { primary, worker }

if (require.main === module) {
  const cluster = require('cluster')
  if (cluster.isPrimary) primary(cluster, (record) => { process.stdout.write(`${JSON.stringify(record)}\n`) })
  else worker(cluster, require('net'), process)
}
