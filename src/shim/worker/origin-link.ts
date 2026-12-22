// The two ends of the way a page and its forked child carry the app's channels for each other (../origin-channel.ts): the
// fork's own message link. A child host relays what they say as it relays any message, a runtime that does not know it
// drops it, and both ends take it out before `ChildProcess` and the child's `process` see their messages. It is no
// message of the IPC channel: it goes on after `disconnect()`, as a handle sent before works on in Node.

import { originHub, type LinkMessage, type OriginLink } from '../origin-channel.js'
import type { FromWorker, ToWorker, WorkerLike } from './protocol.js'

export interface OriginCarried {
  readonly type: 'origin'
  /** `stay`: the IPC channel is closing and the page is not, so the `'disconnect'` that follows is no end of the link. */
  readonly said: LinkMessage | { readonly t: 'stay' }
}

/** What a child's start says of the names open in the page's partition, which also asks it to answer. */
export interface OriginStart { readonly names: readonly string[] }

/**
 * The Worker `make` starts in the other partition, with the app's channels carried to it for as long as it runs. A child
 * whose runtime does not know them never answers, and is left without.
 */
export function carriedWorker (make: (origin: OriginStart) => WorkerLike): WorkerLike {
  const hub = originHub()
  let answered = false
  const link: OriginLink = hub.link('page', [], (said) => { worker.postMessage({ type: 'origin', said }) })
  const worker = make({ names: hub.near })
  const outer: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => {
      if (message.type === 'disconnect') worker.postMessage({ type: 'origin', said: { t: 'stay' } })
      worker.postMessage(message)
    },
    terminate: () => { worker.terminate(); link.end() }
  }
  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    const message = event.data
    if (message.type === 'origin') {
      answered = true
      if (message.said.t !== 'stay') link.receive(message.said)
      return
    }
    const over = message.type === 'failed' || message.type === 'gone' || (message.type === 'exit' && message.orphans !== true)
    if (over || (message.type === 'started' && !answered)) link.end()
    outer.onmessage?.(event)
  }
  worker.onerror = (event) => { link.end(); outer.onerror?.(event) }
  return outer
}

/**
 * The child's end, made before its program loads. The function it returns takes what the page sends and answers whether
 * the message was the link's.
 */
export function carryFrom (origin: OriginStart, post: (message: FromWorker) => void, carries: boolean): (message: ToWorker) => boolean {
  const hub = originHub()
  const names = hub.near
  const link = hub.link('child', origin.names, (said) => { post({ type: 'origin', said }) }, carries)
  post({ type: 'origin', said: { t: 'up', names } })
  let stays = false
  return (message) => {
    if (message.type === 'origin') {
      if (message.said.t === 'stay') stays = true
      else link.receive(message.said)
      return true
    }
    if (message.type === 'disconnect') {
      // The host says this too, for a page that has gone.
      if (!stays) link.end()
      stays = false
    }
    return false
  }
}
