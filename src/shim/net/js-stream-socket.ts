// The `net.Socket` Node puts over a stream of the program's own (its internal `JSStreamSocket`). A program meets it as
// `new tls.TLSSocket(stream)._handle._parentWrap.constructor`, which `http2-wrapper`, and so `got`, takes when it loads
// to make a socket of any Duplex.

import { Socket } from './socket.js'
import type { DuplexLike } from '../tls-engine/transport.js'
import type { TcpSocket } from '../../contracts/handles.js'

/** The stream as the connection a socket reads and writes: nothing is read before the socket asks for it. */
function connectionOver (stream: DuplexLike, abandoned: () => void): TcpSocket {
  let settle: () => void = () => {}
  const closed = new Promise<void>((resolve) => { settle = resolve })
  let over = false
  // As Node's: a stream that closes with neither an end nor an error takes the socket with it.
  stream.on('close', () => { settle(); if (!over) abandoned() })
  const readable = new ReadableStream<Uint8Array>({
    start (controller) {
      stream.on('data', (chunk) => {
        controller.enqueue(new Uint8Array(chunk as Uint8Array))
        if ((controller.desiredSize ?? 0) <= 0) stream.pause()
      })
      stream.on('end', () => { if (!over) { over = true; controller.close() } })
      stream.on('error', (error) => { if (!over) { over = true; controller.error(error) } })
    },
    pull () { stream.resume() },
    cancel () { stream.destroy() }
  }, { highWaterMark: 64 * 1024, size: (chunk) => chunk.byteLength })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => await new Promise<void>((resolve, reject) => {
      stream.write(chunk, (error?: Error | null) => { if (error === null || error === undefined) resolve(); else reject(error) })
    }),
    close: () => { stream.end() },
    abort: () => { stream.destroy() }
  })
  const nothing = async (): Promise<void> => {}
  return {
    id: 'stream',
    readable,
    writable,
    closed,
    close: async () => { stream.destroy(); settle() },
    setNoDelay: nothing,
    setKeepAlive: nothing
  } as unknown as TcpSocket
}

export class JSStreamSocket extends Socket {
  readonly stream: DuplexLike
  /** Node's handle, which a program overrides methods of (`getpeername`). */
  _handle: Record<string, unknown> = {}

  constructor (stream: DuplexLike) {
    super()
    this.stream = stream
    this.attachHandle(connectionOver(stream, () => { this.destroy() }))
  }
}
Object.defineProperty(JSStreamSocket, 'name', { value: 'JSStreamSocket', configurable: true })
