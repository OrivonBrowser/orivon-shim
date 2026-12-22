import { describe, expect, it } from 'vitest'
import stream from '../stream.js'
import { installClosedPromise } from '../stream-web-closed.js'

const IS_CLOSED = Symbol.for('nodejs.webstream.isClosedPromise')

// Node's own web streams carry the property on each instance; a page's carry none. These classes stand for the page's.
const Readable = ReadableStream as unknown as new (source?: UnderlyingSource) => ReadableStream<any>
class PageReadable extends Readable {
  constructor (source?: UnderlyingSource) { super(source); delete (this as any)[IS_CLOSED] }
}
class PageWritable extends WritableStream {
  constructor (sink?: UnderlyingSink) { super(sink); delete (this as any)[IS_CLOSED] }
}
installClosedPromise(PageReadable as never, PageWritable as never)

const ended = async (web: object): Promise<string> => await new Promise((resolve) => { stream.finished(web as never, (error) => { resolve(error == null ? 'ended' : String(error)) }) })
const chunks = (): PageReadable => new PageReadable({ start (c: any) { c.enqueue('a'); c.close() } })
const read = async (web: ReadableStream): Promise<void> => { const reader = web.getReader(); while (!(await reader.read()).done); }

describe('finished on a web stream with no closed promise of its own', () => {
  it('calls back once a reader taken afterwards has drained it', async () => {
    const web = chunks()
    const end = ended(web)
    await read(web)
    expect(await end).toBe('ended')
  })

  it('calls back for a stream already closed or errored', async () => {
    expect(await ended(new PageReadable({ start (c) { c.close() } }))).toBe('ended')
    expect(await ended(new PageReadable({ start (c) { c.error(new RangeError('gone')) } }))).toBe('RangeError: gone')
  })

  it('is not ended by a reader let go, and hears for await, pipeThrough and cancel', async () => {
    const web = chunks()
    let done = false
    const end = ended(web).then((r) => { done = true; return r })
    web.getReader().releaseLock()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(done).toBe(false)
    for await (const _ of web as never as AsyncIterable<unknown>);
    expect(await end).toBe('ended')
    const piped = chunks()
    const pipedEnd = ended(piped)
    await read(piped.pipeThrough(new TransformStream()))
    expect(await pipedEnd).toBe('ended')
    const cancelled = new PageReadable()
    const cancelledEnd = ended(cancelled)
    await cancelled.cancel()
    expect(await cancelledEnd).toBe('ended')
  })

  it('hears a writable close and abort, through promises.finished too', async () => {
    const web = new PageWritable()
    const end = stream.promises.finished(web as never)
    const writer = web.getWriter()
    await writer.close()
    await expect(end).resolves.toBeUndefined()
    const aborted = new PageWritable()
    const abortedEnd = ended(aborted)
    await aborted.getWriter().abort(new RangeError('stop'))
    expect(await abortedEnd).toBe('RangeError: stop')
  })
})
