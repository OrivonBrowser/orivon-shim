// What `http`'s own modules share with `net/tls.ts`, kept apart from it so the namespace of `tls` lists no name Node's
// lacks.

import { invalidArgType } from '../arg-errors.js'

/** Marks a listener of the shim's own, such as the agent's session cache: it does not choose the connection's route. */
export const kOwnListener: unique symbol = Symbol('orivon-node-shim.own-listener')

export const kTlsServer: unique symbol = Symbol('orivon-node-shim.tls-server')

/** The first argument of a secure server, refused as Node refuses it: options, a listener, or nothing. */
export function checkServerArgument (value: unknown): void {
  if (value === undefined || value === null || typeof value === 'function') return
  if (typeof value !== 'object' || Array.isArray(value)) throw invalidArgType('options', 'of type object', value)
  const { SNICallback } = value as { SNICallback?: unknown }
  if (!SNICallback || typeof SNICallback === 'function') return
  const error = invalidArgType('options.SNICallback', 'of type function', SNICallback)
  error.message = error.message.replace('" argument ', '" property ')
  throw error
}
