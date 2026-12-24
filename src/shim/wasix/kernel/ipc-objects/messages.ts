// A System V message queue: messages in the order they came, each with the type a receiver picks by.

import { LIMITS } from '../limits.js'
import type { Process } from '../types.js'
import { IpcObject } from './table.js'

export const MSG_NOERROR = 0o10000
export const MSG_EXCEPT = 0o20000
export const MSG_COPY = 0o40000
/** Linux's defaults (`MSGMAX`, `MSGMNB`); the queues a family may hold are this host's own. */
export const MESSAGE_MOST = 8192
export const QUEUE_BYTES = 16384
export const QUEUES_MOST = LIMITS.messageQueues

export interface Message { readonly type: number, readonly data: Uint8Array }

export class MessageQueue extends IpcObject {
  readonly messages: Message[] = []
  bytes = 0
  limit = QUEUE_BYTES
  stime = 0
  rtime = 0
  lastSender = 0
  lastReceiver = 0

  constructor (process: Process, mode: number) {
    super(process, mode)
  }

  /** Linux also bounds how many messages wait by the byte limit, so that empty ones cannot pile up. */
  room (length: number): boolean {
    return this.bytes + length <= this.limit && this.messages.length < this.limit
  }

  /** The message `msgrcv` takes for `type`: the first, the first of the type or not of it, or the lowest up to its size. */
  pick (type: number, flags: number): number {
    if ((flags & MSG_COPY) !== 0) return type >= 0 && type < this.messages.length ? type : -1
    if (type === 0) return this.messages.length > 0 ? 0 : -1
    if (type > 0) return this.messages.findIndex((message) => (message.type === type) !== ((flags & MSG_EXCEPT) !== 0))
    let best = -1
    this.messages.forEach((message, index) => {
      if (message.type <= -type && (best < 0 || message.type < (this.messages[best] as Message).type)) best = index
    })
    return best
  }
}
