// The Worker's side of its control channel, behind an interface so the
// runtime's spawn and fork halves run in a unit test without a real Worker.

import { postDatagrams } from './datagram-lane.js'
import type { FromWorker, StreamName, ToWorker } from './protocol.js'

export interface ParentChannel {
  post (message: FromWorker, transfer?: Transferable[]): void
  /** Registered synchronously while the start message is handled, so nothing sent after it is missed. */
  onMessage (handler: (message: ToWorker) => void): void
}

/** Upon each of these the page closes what the program had open. */
const LAST: ReadonlySet<FromWorker['type']> = new Set(['exit', 'crash', 'gone'])

/** A real Worker's parent: `post` is its scope's. The datagrams a program sent before it ended go before the word that it has. */
export function parentOf (post: (message: FromWorker, transfer: Transferable[]) => void, onMessage: ParentChannel['onMessage']): ParentChannel {
  return {
    post: (message, transfer = []) => {
      if (LAST.has(message.type)) postDatagrams()
      post(message, transfer)
    },
    onMessage
  }
}

/** The parent, whose messages are kept until it is settled who takes them: each who asks before that hears them all. */
export class KeptParent implements ParentChannel {
  readonly #parent: ParentChannel
  readonly #handlers: Array<(message: ToWorker) => void> = []
  #kept: ToWorker[] | undefined = []

  constructor (parent: ParentChannel) {
    this.#parent = parent
    parent.onMessage((message) => {
      this.#kept?.push(message)
      for (const handler of this.#handlers) handler(message)
    })
  }

  post (message: FromWorker, transfer?: Transferable[]): void { this.#parent.post(message, transfer) }

  onMessage (handler: (message: ToWorker) => void): void {
    for (const message of this.#kept ?? []) handler(message)
    this.#handlers.push(handler)
  }

  settled (): void { this.#kept = undefined }
}

/** Output the page acknowledges chunk by chunk, so a program writing faster than the page reads is paused. */
export class OutputAcks {
  readonly #waiting: Record<StreamName, Array<() => void>> = { stdout: [], stderr: [] }

  wait (stream: StreamName): Promise<void> {
    return new Promise((resolve) => { this.#waiting[stream].push(resolve) })
  }

  ack (stream: StreamName): void {
    this.#waiting[stream].shift()?.()
  }
}
