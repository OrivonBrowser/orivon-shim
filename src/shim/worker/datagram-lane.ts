// A UDP socket's datagrams between the page that owns the socket and the Worker that uses it, on a port of their own. A
// transferred stream would carry them too, at one message there and one back for each. Here what one turn has at hand goes
// as one message, and each way has a window: past it the page stops reading, so the browser drops as UDP does, and the
// Worker's writes wait. Nothing waits for a datagram that has not come.

import { arrived as heard } from '../fs/outside.js'
import type { Datagram } from '../../contracts/handles.js'
import { type Batch, type Carried, eachDatagram, fits, Packer } from './datagram-batch.js'
import { type Sending, WrittenCount, type Written } from './relayed-writable.js'

/** Datagrams on their way to the Worker or waiting there unread: as many as the browser itself holds for a page. */
const IN_WINDOW = 256
/** Datagrams of the Worker the page's stream has not taken: as many as the browser takes at once. */
const OUT_WINDOW = 64
/** The most in one message, so that a long run of them does not keep the other side waiting. */
const MOST = 64
/** Microtasks without another datagram after which what was gathered goes: a stream hands over one every few. */
const QUIET = 16

type ToWorker =
  | { readonly datagrams: Batch }
  | { readonly ended: true, readonly error?: unknown }
  /** That many of the Worker's datagrams were taken. */
  | { readonly taken: number }
type ToPage =
  | { readonly datagrams: Batch }
  /** One the format cannot say. */
  | { readonly odd: Carried }
  | { readonly read: number }
  | { readonly cancel: true }
  | { readonly close: true }
  | { readonly abort: true, readonly reason: unknown }

/** The platform's own, taken before `async_hooks` can put one in its place that tells the app of every microtask. */
const microtask = queueMicrotask.bind(globalThis)

/** Calls `run` in this turn, once nothing asked again for QUIET microtasks. */
function onceQuiet (run: () => void): () => void {
  let asked = 0
  let waiting = false
  const wait = (seen: number, hops: number): void => {
    if (seen === asked && hops === QUIET) {
      waiting = false
      run()
      return
    }
    const now = asked
    microtask(() => { wait(now, now === seen ? hops + 1 : 0) })
  }
  return () => {
    asked++
    if (waiting) return
    waiting = true
    wait(asked, 0)
  }
}

/** What holds datagrams of this realm's sockets that are not posted yet. */
const holding = new Set<Gathering>()

/** Posts every datagram a program of this realm wrote: a write is answered before its datagram is posted, and what is said after it on another port must not pass it. */
export function postDatagrams (): void { for (const gathering of [...holding]) gathering.flush() }

/** Gathers datagrams and posts them together. */
class Gathering {
  readonly #packer = new Packer()
  readonly #post: (batch: Batch) => void
  readonly #soon = onceQuiet(() => { this.flush() })

  constructor (post: (batch: Batch) => void) { this.#post = post }

  add (datagram: Carried): void {
    if (!this.#packer.add(datagram)) {
      this.flush()
      this.#packer.add(datagram)
    }
    if (this.#packer.count >= MOST) this.flush()
    else {
      holding.add(this)
      this.#soon()
    }
  }

  flush (): void {
    holding.delete(this)
    if (this.#packer.count > 0) this.#post(this.#packer.take())
  }
}

export interface PageLane {
  /** The Worker's end, to transfer. */
  readonly port: MessagePort
  /** Datagrams of the Worker that arrived, and those written since: what a handle's close waits for. */
  readonly written: Written
}

/** The page's end; `over` is told once, when the writable is closed, aborted or failed. `wire` makes an error one a message can carry. */
export function pageLane (readable: ReadableStream<Datagram>, writable: WritableStream<Datagram>, wire: (error: unknown) => unknown, over: (error?: unknown) => void): PageLane {
  const { port1, port2 } = new MessageChannel()
  const post = (message: ToWorker, transfer: Transferable[] = []): void => { port1.postMessage(message, transfer) }
  const reader = readable.getReader()
  const writer = writable.getWriter()
  let reading = true
  let writing = true
  let more: (() => void) | undefined
  const doneWith = (): void => { if (!reading && !writing) port1.close() }
  const written = new WrittenCount((error) => {
    writing = false
    over(error)
    // The socket is over: a read that waited for the Worker sees it now.
    more?.()
    doneWith()
  })

  let credit = IN_WINDOW
  const gathering = new Gathering((datagrams) => { post({ datagrams }, [datagrams.data.buffer]) })
  const readAll = async (): Promise<void> => {
    let failed: { error: unknown } | undefined
    try {
      for (;;) {
        if (credit <= 0) await new Promise<void>((resolve) => { more = resolve })
        const { done, value } = await reader.read()
        if (done) break
        credit--
        gathering.add(value)
      }
    } catch (error) {
      failed = { error: wire(error) }
    }
    gathering.flush()
    post({ ended: true, ...failed })
    reading = false
    doneWith()
  }
  void readAll()

  let taken = 0
  const tell = onceQuiet(() => {
    if (writing) post({ taken })
    taken = 0
  })
  const settled = (): void => {
    written.made()
    taken++
    tell()
  }
  const write = (datagram: Carried): void => {
    written.arrived++
    writer.write(datagram).then(settled, settled)
  }
  writer.closed.then(() => { written.finish() }, (error: unknown) => { written.finish(error) })

  port1.onmessage = ({ data: message }: MessageEvent<ToPage>) => {
    if ('datagrams' in message) eachDatagram(message.datagrams, write)
    else if ('odd' in message) write(message.odd)
    else if ('read' in message) {
      credit += message.read
      more?.()
      more = undefined
    } else if ('cancel' in message) {
      more?.()
      void reader.cancel().catch(() => {})
    } else if ('close' in message) writer.close().catch(() => {})
    else writer.abort(message.reason).then(() => { written.finish() }, (error: unknown) => { written.finish(error) })
  }
  return { port: port2, written }
}

export interface WorkerLane {
  readonly readable: ReadableStream<Datagram>
  readonly sending: Sending
}

/** The Worker's end: a socket's two streams. `unwire` turns what `wire` made into an error again. */
export function workerLane (port: MessagePort, unwire: (wired: unknown) => unknown): WorkerLane {
  const post = (message: ToPage, transfer: Transferable[] = []): void => { port.postMessage(message, transfer) }

  let incoming!: ReadableStreamDefaultController<Datagram>
  let ended = false
  let arrived = 0
  let read = 0
  const tellRead = onceQuiet(() => {
    if (ended) return
    const now = arrived - queued()
    if (now === read) return
    post({ read: now - read })
    read = now
  })
  const queued = (): number => IN_WINDOW - (incoming.desiredSize ?? IN_WINDOW)
  const readable = new ReadableStream<Datagram>({
    start: (controller) => { incoming = controller },
    pull: () => { tellRead() },
    cancel: () => {
      ended = true
      post({ cancel: true })
    }
  }, new CountQueuingStrategy({ highWaterMark: IN_WINDOW }))

  let room = OUT_WINDOW
  let sent = 0
  let wake: (() => void) | undefined
  let outgoing!: WritableStreamDefaultController
  let finish!: (error?: unknown) => void
  const told = new Promise<void>((resolve, reject) => {
    finish = (error) => { if (error === undefined) resolve(); else reject(error as Error) }
  })
  told.catch(() => {})
  const gathering = new Gathering((datagrams) => { post({ datagrams }, [datagrams.data.buffer]) })
  const put = (datagram: Carried): void => {
    room--
    sent++
    if (fits(datagram)) {
      gathering.add(datagram)
      return
    }
    gathering.flush()
    post({ odd: datagram })
  }
  const stream = new WritableStream<Datagram>({
    start: (controller) => { outgoing = controller },
    write: (datagram) => {
      if (room > 0) {
        put(datagram)
        return
      }
      gathering.flush()
      return new Promise<void>((resolve) => { wake = resolve }).then(() => { put(datagram) })
    },
    close: async () => {
      gathering.flush()
      post({ close: true })
      await told
    },
    abort: async (reason) => {
      gathering.flush()
      post({ abort: true, reason })
      await told.catch(() => {})
    }
  }, new CountQueuingStrategy({ highWaterMark: OUT_WINDOW }))

  port.onmessage = ({ data: message }: MessageEvent<ToWorker>) => {
    heard()
    if ('datagrams' in message) {
      eachDatagram(message.datagrams, (datagram) => {
        if (ended) return
        arrived++
        // Bytes of its own: a program may keep one datagram, or transfer it.
        incoming.enqueue({ ...datagram, data: datagram.data.slice() })
      })
    } else if ('taken' in message) {
      room += message.taken
      wake?.()
      wake = undefined
    } else if (!ended) {
      ended = true
      if (message.error === undefined) incoming.close()
      else incoming.error(unwire(message.error))
    }
  }
  return {
    readable,
    sending: {
      stream: stream as WritableStream<unknown>,
      sent: () => {
        gathering.flush()
        return sent
      },
      over: (error) => {
        finish(error)
        if (error !== undefined) outgoing.error(error)
        wake?.()
      }
    }
  }
}
