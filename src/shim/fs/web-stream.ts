// `FileHandle#readableWebStream`: a byte `ReadableStream` that reads the handle in chunks of up to 16 KiB, at the handle's
// own position, as Node's does. Nothing here knows the handle's class (handle.ts passes what the stream needs), so the
// two files do not import each other.
//
// The stream keeps the handle open while it is in use (`hold`). It lets go when it reaches the end of the file, when it is
// cancelled, or when the handle is closed (`onClose`), and it closes the handle too when it was made with `autoClose`.
// The handle's `close()` is therefore never the end of a read in progress: the stream ends first, with its reads answered
// as done.

/** What the stream needs of the handle it reads. */
export interface WebStreamSource {
  /** One read into `view` at the handle's position: the number of bytes read, 0 at the end of the file. */
  read (view: Uint8Array): Promise<number>
  close (): Promise<void>
  /** Keeps the handle open until `release`. */
  hold (): void
  release (): void
  /** Calls `listener` once, when the handle is closed. */
  onClose (listener: () => void): void
}

/** Node's `autoAllocateChunkSize` for this stream: the size of the buffer a default reader's read is given. */
const CHUNK_SIZE = 16384

export function webStreamOf (source: WebStreamSource, autoClose: boolean): ReadableStream<Uint8Array> {
  let finished = false
  let controller: ReadableByteStreamController | undefined

  /** The stream is over, however it ended: the handle is let go of, and closed when asked. */
  const done = async (): Promise<void> => {
    if (finished) return
    finished = true
    source.release()
    if (autoClose) await source.close()
  }

  const readable = new ReadableStream<Uint8Array>({
    type: 'bytes',
    autoAllocateChunkSize: CHUNK_SIZE,
    start (started) { controller = started as ReadableByteStreamController },
    async pull (pulled) {
      const request = (pulled as ReadableByteStreamController).byobRequest
      const view = request?.view
      if (request === null || request === undefined || view === null || view === undefined) return
      let bytesRead: number
      try {
        bytesRead = await source.read(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      } catch (error) {
        // A read the handle's close cut short is not the reader's error: the stream has already ended.
        if (finished) return
        throw error
      }
      if (finished) return
      if (bytesRead === 0) {
        pulled.close()
        await done()
      }
      request.respond(bytesRead)
    },
    async cancel () { await done() }
  })

  source.hold()
  source.onClose(() => {
    if (finished) return
    // The handle is closing: the reader is told the stream is over, as a cancelled stream tells it.
    try {
      const pending = controller?.byobRequest
      controller?.close()
      pending?.respond(0)
    } catch { /* the stream had already ended or failed */ }
    void done()
  })
  return readable
}
