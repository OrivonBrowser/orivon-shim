// `_http_incoming` module target (module-map.ts): `IncomingMessage` as `http` exports it, and Node's own `readStart` and
// `readStop`, which resume and pause the socket a message is read from.

import { IncomingMessage } from '../../http/message.js'

interface PausableSocket { _paused?: boolean, readable?: boolean, resume: () => unknown, pause: () => unknown }

export function readStart (socket: PausableSocket | null | undefined): void {
  if (socket && !socket._paused && socket.readable) {
    socket.resume()
  }
}

export function readStop (socket: PausableSocket | null | undefined): void {
  if (socket) {
    socket.pause()
  }
}

export { IncomingMessage }

export default { IncomingMessage, readStart, readStop }
