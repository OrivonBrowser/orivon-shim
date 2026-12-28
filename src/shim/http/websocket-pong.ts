// The client's answers to the server's pings. While the socket still holds what was written before, only the newest
// ping waits for its pong (RFC 6455 section 5.5.3 allows it), so a server that pings and never reads fills no queue.

export interface PongSocket {
  readonly writableNeedDrain?: boolean
  once: (event: 'drain', listener: () => void) => unknown
}

/** `send` writes one pong; the returned function is given each ping's payload. */
export function pongSender (socket: PongSocket, send: (payload: Uint8Array) => void): (payload: Uint8Array) => void {
  let waiting: Uint8Array | undefined
  return (payload) => {
    if (waiting === undefined && socket.writableNeedDrain !== true) { send(payload); return }
    if (waiting === undefined) {
      socket.once('drain', () => {
        const newest = waiting!
        waiting = undefined
        send(newest)
      })
    }
    // A copy: the payload may be a view of the chunk it arrived in.
    waiting = payload.slice()
  }
}
