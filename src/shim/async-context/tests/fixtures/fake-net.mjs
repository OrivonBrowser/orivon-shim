// `orivon.net.listen` over Node's own sockets, then the bundle named on the command line.
import net from 'node:net'
import { Duplex } from 'node:stream'
import { pathToFileURL } from 'node:url'

const tcp = (socket) => {
  const web = Duplex.toWeb(socket)
  return { id: 'x', closed: new Promise(() => {}), close: async () => { socket.destroy() }, readable: web.readable, writable: web.writable, remoteAddress: socket.remoteAddress, remotePort: socket.remotePort, localAddress: '127.0.0.1', localPort: socket.localPort ?? 0, setNoDelay: async () => {}, setKeepAlive: async () => {} }
}
globalThis.orivon = {
  net: {
    listen: async ({ port }) => {
      const server = net.createServer()
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
      const connections = new ReadableStream({ start (controller) { server.on('connection', (socket) => controller.enqueue(tcp(socket))) } })
      return { id: 's', closed: new Promise(() => {}), close: async () => { server.close() }, connections, localAddress: '127.0.0.1', localPort: server.address().port }
    }
  }
}
await import(pathToFileURL(process.argv[2]).href)
