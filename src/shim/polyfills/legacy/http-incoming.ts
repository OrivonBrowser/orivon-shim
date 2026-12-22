// `_http_incoming` module target (module-map.ts): `IncomingMessage` as `http` exports it, and Node's own `readStart` and
// `readStop`, which resume and pause the socket a message is read from.

import { IncomingMessage } from '../../http/message.js'
import { pinNames } from '../../pin-names.js'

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

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ IncomingMessage, readStart, readStop }, {
  IncomingMessage: 'IncomingMessage',
  readStart: 'readStart',
  readStop: 'readStop'
})
