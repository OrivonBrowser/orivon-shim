// Node's `net._createServerHandle(address, port, addressType, fd, flags)`: a listening handle that `server.listen`
// takes, or the negative error number of one that cannot be made. Node binds it at once; here the handle carries what
// was asked and the browser is asked at `listen`, so a taken or refused port is the server's 'error', not this
// call's number. What cannot bind at all is the number Node answers.

import { scopeForHost } from '../bind-scope.js'
import { isIP } from './isip.js'

const EACCES = -13
const EINVAL = -22
const EADDRNOTAVAIL = -99

/** What `server.listen(handle)` and `dgram`'s `bind(handle)` read from one of the shim's handles. */
export const kHandleSpec: unique symbol = Symbol('orivon-node-shim.handle-spec')

export interface HandleSpec {
  readonly port: number
  readonly host: string | undefined
  readonly path: string | undefined
}

/** The spec of a shim handle, given as it is or as `{ handle }` / `{ _handle }`, or `undefined` for anything else. */
export function listenSpec (value: unknown): HandleSpec | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const held = value as { [kHandleSpec]?: HandleSpec, handle?: unknown, _handle?: unknown }
  return held[kHandleSpec] ?? listenSpec(held.handle) ?? listenSpec(held._handle)
}

/** The negative error number of a bind of `port` at `address` that cannot succeed, or `undefined`. */
export function bindRefusal (address: string | undefined, port: number, fd: unknown): number | undefined {
  if (typeof fd === 'number' && fd >= 0) return EINVAL
  if (address !== undefined && scopeForHost(address) === undefined) return isIP(address) === 0 ? EINVAL : EADDRNOTAVAIL
  if (port > 0 && port < 1024) return EACCES
  return undefined
}

/** The methods a handle of both kinds shares: it holds no descriptor and keeps nothing alive. */
export function handleBase (spec: HandleSpec): Record<string | symbol, unknown> {
  return {
    [kHandleSpec]: spec,
    fd: -1,
    ref (): void {},
    unref (): void {},
    hasRef: (): boolean => true,
    close (callback?: () => void): void { if (callback !== undefined) queueMicrotask(callback) },
    getsockname (out: { address?: string, port?: number, family?: string }): number {
      const host = spec.host ?? '0.0.0.0'
      Object.assign(out, { address: host, port: spec.port, family: isIP(host) === 6 ? 'IPv6' : 'IPv4' })
      return 0
    }
  }
}

export function _createServerHandle (address: string | null | undefined, port: number | null | undefined, addressType?: number, fd?: number, _flags?: number): unknown {
  if (addressType === -1) {
    // A pipe: the address is its path.
    const spec = { port: 0, host: undefined, path: address ?? '' }
    return { ...handleBase(spec), listen: (): number => 0 }
  }
  const host = address ?? undefined
  const asked = port ?? 0
  const refused = bindRefusal(host, asked < 0 ? 0 : asked, fd)
  if (refused !== undefined) return refused
  const spec = { port: asked < 0 ? 0 : asked, host, path: undefined }
  return { ...handleBase(spec), listen: (): number => 0 }
}
