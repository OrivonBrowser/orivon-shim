// What a socket that lives in the kernel offers beside an open file, for the socket calls to use. A pipe has none of it:
// `sock_send` and `sock_recv` on one are its `write` and `read`.

import type { Call, OpenFile } from '../types.js'
import type { SendOptions, Taken } from './conduit.js'

export interface LocalSocket extends OpenFile {
  readonly kind: 'socket'
  readonly local: true
  readonly socketType: 'stream' | 'dgram'
  receive (call: Call, max: number, options: { readonly dontWait?: boolean, readonly peek?: boolean, readonly waitAll?: boolean }): Promise<Taken>
  send (call: Call, data: Uint8Array, options: Partial<SendOptions>): Promise<number>
  shutdown (read: boolean, write: boolean): void
}

export function isLocalSocket (file: OpenFile): file is LocalSocket {
  return (file as { local?: unknown }).local === true
}
