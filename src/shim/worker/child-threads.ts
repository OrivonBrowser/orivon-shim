// A forked child's threads, where the site is cross-origin isolated. A child that blocks (`Atomics.wait`) right after
// `new Worker()` cannot start that Web Worker itself, so the realm that started the child (the page, or the child host)
// makes it and serves its orivon.* (hosted-workers.ts, which the child's side never imports). The child holds a *maker* port to that realm; each thread made
// that way, and each child such a realm starts, holds one of its own, so a request never waits on a realm that is
// blocked.

import { threadHub } from './thread-hub.js'

/** This realm's `new Worker` asks over `port` for its Workers, and a child it starts gets a maker port from there. */
export function useMaker (port: MessagePort): void {
  const hub = threadHub()
  hub.requestWorker = (name, link) => { port.postMessage({ type: 'thread-worker', name, link }, [link]) }
  hub.requestChild = (name, link, kind) => { port.postMessage({ type: 'thread-worker', name, link, kind }, [link]) }
  let made = 0
  hub.newMaker = () => {
    const id = ++made
    const { port1, port2 } = new MessageChannel()
    port.postMessage({ type: 'thread-maker', id, port: port2 }, [port2])
    return { port: port1, end: () => { port.postMessage({ type: 'thread-maker-end', id }) } }
  }
  ;(port as { unref?: () => void }).unref?.()
}
