// The end of its own a connect asks for, `localPort` and `localAddress`. The browser carries the port
// (`orivon.net.connect`'s `localPort`) and no address: an address is honoured where the connection left from it
// anyway, and refused otherwise with Node's error for an address it cannot bind, after the connect, which is when
// the address used is known. A browser without the port (`chosenEndpoints`) is asked nothing and checks nothing.

import type { TcpSocket } from '../../contracts/handles.js'
import { chosenEndpoints, sameAddress } from '../bind-scope.js'
import { systemError, toNodeError } from '../node-errors.js'
import { isTakenPort } from '../limit-retry.js'

export interface LocalEnd {
  readonly port?: number
  /** Absent for every interface, which is what a connect does anyway. */
  readonly address?: string
}

/** Every interface, as an address: what a connect that names it gets whatever the browser does. */
const ANY = ['0.0.0.0', '::']

/** What a connect to be made with `options` asks of its own end, or `undefined` when it asks nothing that is carried. */
export function localEnd (options: Readonly<Record<string, unknown>>): LocalEnd | undefined {
  if (!chosenEndpoints()) return undefined
  const { localPort, localAddress } = options
  const port = typeof localPort === 'number' && localPort !== 0 ? localPort : undefined
  const address = typeof localAddress === 'string' && localAddress !== '' && !ANY.some((any) => sameAddress(any, localAddress)) ? localAddress : undefined
  return port === undefined && address === undefined ? undefined : { ...(port === undefined ? {} : { port }), ...(address === undefined ? {} : { address }) }
}

/** Node's error for a bind of its own end, which it words with `bind` whatever was connected to. */
function bindFailure (code: string, end: LocalEnd): Error {
  const context = { address: end.address ?? '0.0.0.0', ...(end.port === undefined ? {} : { port: end.port }) }
  return Object.assign(systemError(code, 'bind', context), { orivonCode: code === 'EACCES' ? 'denied' as const : 'unreachable' as const })
}

/** The refusal of a port the system would not give an app, or that is no port at all, made before anything is dialled. */
export function localRefusal (end: LocalEnd | undefined): Error | undefined {
  if (end?.port === undefined) return undefined
  if (end.port > 0 && end.port < 1024) return bindFailure('EACCES', end)
  return Number.isInteger(end.port) && end.port >= 1024 && end.port <= 65535 ? undefined : bindFailure('EINVAL', end)
}

/**
 * One dial that leaves from `end`: the port goes with it, a taken one is Node's `EADDRINUSE`, and a connection that
 * did not leave from the address named is closed and refused.
 */
export async function dialFrom<O extends object> (dial: (opts: O & { localPort?: number }) => Promise<TcpSocket>, opts: O, end: LocalEnd | undefined): Promise<TcpSocket> {
  const refused = localRefusal(end)
  if (refused !== undefined) throw refused
  let handle: TcpSocket
  try {
    handle = await dial(end?.port === undefined ? opts : { ...opts, localPort: end.port })
  } catch (error) {
    if (end?.port === undefined || !isTakenPort(error)) throw error
    throw toNodeError(error, { syscall: 'bind', address: end.address ?? '0.0.0.0', port: end.port })
  }
  if (end?.address === undefined || sameAddress(handle.localAddress, end.address)) return handle
  handle.close().catch(() => {})
  throw bindFailure('EADDRNOTAVAIL', { address: end.address })
}
