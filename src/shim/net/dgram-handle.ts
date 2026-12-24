// Node's `dgram._createSocketHandle(address, port, addressType, fd, flags)`: a UDP handle `socket.bind` takes, or the
// negative error number of one that cannot be made. Its `send` and `recvStart` run over a socket of the shim's own,
// made at the first use.

import { Buffer } from 'buffer'
import { getOrivon } from '../orivon-global.js'
import { retryLimitedListen } from '../limit-retry.js'
import { Socket } from './dgram-socket.js'
import { isIP } from './isip.js'
import { bindRefusal, handleBase, type HandleSpec } from './server-handle.js'

interface SendRequest { oncomplete?: (status: number, sent: number) => void }

export function _createSocketHandle (address: string | null | undefined, port: number | null | undefined, addressType?: string, fd?: number, _flags?: number): unknown {
  const host = address ?? undefined
  const asked = port === null || port === undefined || port < 0 ? 0 : port
  const refused = bindRefusal(host, asked, fd)
  if (refused !== undefined) return refused

  const spec: HandleSpec = { port: asked, host, path: undefined }
  let socket: Socket | undefined
  let receiving = false
  const own = (): Socket => {
    if (socket === undefined) {
      const six = addressType === 'udp6' || isIP(host ?? '') === 6
      socket = new Socket(async (opts) => await retryLimitedListen(async () => await getOrivon().net.udpBind(opts)), undefined, { type: six ? 'udp6' : 'udp4' })
      socket.on('error', () => {})
      socket.on('message', (message: unknown, rinfo: unknown) => {
        if (receiving) handle.onmessage?.((message as Uint8Array).length, handle, message, rinfo)
      })
      socket.bind(asked, host)
    }
    return socket
  }

  const handle: Record<string | symbol, unknown> & { onmessage?: (...args: unknown[]) => void } = {
    ...handleBase(spec),
    type: addressType,
    bind: (): number => 0,
    bind6: (): number => 0,
    recvStart (): number { receiving = true; own(); return 0 },
    recvStop (): number { receiving = false; return 0 },
    send (request: SendRequest, list: ReadonlyArray<Uint8Array | string>, _count: number, toPort?: number, toAddress?: string): number {
      if (toPort === undefined) return EINVAL_SEND
      const data = Buffer.concat(list.map((part) => Buffer.from(part as Uint8Array)))
      own().send(data, toPort, toAddress, (error: unknown) => { request?.oncomplete?.(error === null || error === undefined ? 0 : -1, data.length) })
      return 0
    },
    close (callback?: () => void): void {
      if (socket !== undefined) socket.close(callback)
      else if (callback !== undefined) queueMicrotask(callback)
      socket = undefined
    }
  }
  return handle
}

const EINVAL_SEND = -22
