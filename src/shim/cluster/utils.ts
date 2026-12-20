// The messages a primary and its workers send each other over the fork's IPC channel (`cmd: 'NODE_CLUSTER'`), and the
// acknowledgement of each: a reply names the `seq` of the message it answers, and the callback given with the message
// takes it. One set of callbacks per cluster, so the two roles of a test realm keep apart.

import type { EventEmitter } from 'events'

/** What a role sends through: an IPC channel of a child (primary) or the worker's own process. */
export interface Channel {
  readonly connected: boolean
  send (message: unknown, ...rest: unknown[]): boolean
}

export type Reply = (this: never, message: Record<string, unknown>, handle?: unknown) => void

export interface Intercom {
  sendHelper (channel: Channel, message: Record<string, unknown>, handle?: unknown, callback?: Reply): boolean
  /** The `internalMessage` listener of `worker`: replies go to the callback they answer, the rest to `fallback`. */
  internal (worker: EventEmitter, fallback: Reply): (message: Record<string, unknown>, handle?: unknown) => void
}

export function createIntercom (): Intercom {
  const callbacks = new Map<number, Reply>()
  let seq = 0
  return {
    sendHelper (channel, message, handle, callback) {
      if (!channel.connected) return false
      const marked = { cmd: 'NODE_CLUSTER', ...message, seq }
      if (typeof callback === 'function') callbacks.set(seq, callback)
      seq += 1
      return channel.send(marked, handle)
    },
    internal (worker, fallback) {
      return (message, handle) => {
        if (message.cmd !== 'NODE_CLUSTER') return
        let run = fallback
        if (message.ack !== undefined) {
          const callback = callbacks.get(message.ack as number)
          if (callback !== undefined) {
            run = callback
            callbacks.delete(message.ack as number)
          }
        }
        Reflect.apply(run, worker, [message, handle])
      }
    }
  }
}
