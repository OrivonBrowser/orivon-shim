// What a listen, a bind, a connect or a datagram send the browser refuses reads as to the app.
//
// The broker answers a call that no permission of the app covers with 'denied' and a sentence that names no port and
// no host, whatever was asked. The shim knows what the app asked for. So the error an app gets for such a call is
// the one Node gives for a call the system refused: `EACCES`, with `errno`, `syscall`, `address` and `port` as Node
// sets them, which is what a program written for Node tests. `EACCES` is Node's code for a call the caller has no
// right to make, and no program asks again on it as one does on a connection that was refused or timed out.
// `orivonCode` stays 'denied'.
//
// The message begins as Node's does for the call, and goes on with what was asked, the browser's own words, and the
// permission that would cover it, named as a build's report names it, with the port or the host it would have to
// list: a porter who declared the key with other ports learns which one is missing. It holds nothing but what the
// app's call asked for: the port and the host it passed, and for one it left out what Node reports there
// (`0.0.0.0` for no address, no port for port 0). Nothing of an answer is in it: not the loopback address of an ask
// the shim narrowed (`../bind-scope.ts`), not an address a name resolved to, not a port a permission lists.

import { systemError, type NodeShapedError } from '../node-errors.js'
import { bindTarget } from '../bind-scope.js'

/** The browser's own words for a refusal, or `undefined` for a failure that is none. */
function refusalWords (error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const { code, message } = error as { code?: unknown, message?: unknown }
  return code === 'denied' && typeof message === 'string' ? message : undefined
}

/** Node's error for `syscall` refused at `address` and `port`, its message `head` then the shim's `sentence`. */
function refusal (syscall: string, head: string, address: string, port: number, sentence: string): NodeShapedError {
  const at = port > 0 ? `${address}:${String(port)}` : address
  // As Node, an error for port 0 has no `port`.
  const fields = systemError('EACCES', syscall, port > 0 ? { address, port } : { address })
  return Object.assign(new Error(`${head} ${at} - ${sentence}`), fields, { orivonCode: 'denied' as const })
}

/**
 * The error for a `listen` (TCP) or a `bind` (UDP) of `port` at `host` that the browser refused, or `undefined`
 * when `error` is no refusal. `host` is what the app passed, `undefined` when it passed none. An ask for every
 * interface is one the shim narrows to this device when the wide one is refused, so both permissions are named; an
 * ask for this device is covered by either.
 */
export function refusedOpen (error: unknown, syscall: 'listen' | 'bind', host: string | undefined, port: number, any = '0.0.0.0'): NodeShapedError | undefined {
  const words = refusalWords(error)
  if (words === undefined) return undefined
  const [protocol, action, key] = syscall === 'listen' ? ['TCP', 'listen on', 'net.tcp.listen'] : ['UDP', 'bind', 'net.udp.bind']
  const local = host !== undefined && bindTarget(host)?.scope === 'local'
  const what = port > 0 ? `${protocol} port ${String(port)}` : `a free ${protocol} port`
  const where = local ? `on ${host}` : 'on every interface'
  const [listed, again] = port > 0 ? [`${String(port)} in the ports of`, 'of'] : ['ports in', 'in']
  const permission = local ? `${key}.local or ${key}.network` : `${key}.network, or ${again} ${key}.local for this device only`
  // Node words a refused listen with the system's text, a refused bind of a datagram socket without.
  const head = syscall === 'listen' ? 'listen EACCES: permission denied' : 'bind EACCES'
  return refusal(syscall, head, host ?? any, port,
    `Orivon refused to ${action} ${what} ${where} (${words}). It needs ${listed} ${permission}.`)
}

/**
 * The error for a connect to `host` and `port` that the browser refused, or `undefined` when `error` is no refusal.
 * `secure` says the browser was asked to make the connection a TLS one, which has a permission of its own.
 */
export function refusedConnect (error: unknown, host: string, port: number, secure: boolean): NodeShapedError | undefined {
  const words = refusalWords(error)
  if (words === undefined) return undefined
  const target = `${host}:${String(port)}`
  return refusal('connect', 'connect EACCES', host, port,
    `Orivon refused ${secure ? 'a TLS connection' : 'a connection'} to ${target} (${words}). ` +
    `It needs ${target} in the hosts of ${secure ? 'net.https.connect' : 'net.tcp.connect'}.`)
}

/**
 * The error for a datagram to `host` and `port` that the browser refused to send, or what a client that read the
 * refusal from the socket reports: Node's `EACCES` for `send`, naming the permission that would cover it.
 */
export function refusedSend (host: string, port: number): NodeShapedError {
  const target = `${host}:${String(port)}`
  return refusal('send', 'send EACCES', host, port,
    `Orivon refused to send a datagram to ${target} (denied). It needs ${target} in the hosts of net.udp.send.`)
}
