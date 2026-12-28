// `session.createInterruptedDownload`: a download of an earlier run, taken up where it stopped. `will-download` hands
// out an item that is `interrupted`; nothing is asked for until `resume()`, which asks for the bytes after those kept
// and writes them onto the file at `path`. An answer of 200, a file shorter than `offset`, or no `ETag` or
// `Last-Modified` to make sure the file is the same one, starts it again from the first byte, as Chromium does.

import { DownloadItem, downloadName, event, partsOf, STATE, type DownloadDeps, type State, writeWhole } from './download-item.js'
import type { EventEmitter } from './emitter.js'

export interface InterruptedOptions {
  readonly path?: unknown
  readonly urlChain?: unknown
  readonly mimeType?: unknown
  readonly offset?: unknown
  readonly length?: unknown
  readonly lastModified?: unknown
  readonly eTag?: unknown
  readonly startTime?: unknown
}

export interface Interrupted {
  readonly path: string
  readonly urlChain: string[]
  readonly mimeType: string
  readonly offset: number
  readonly length: number
  readonly lastModified: string
  readonly eTag: string
  readonly startTime: number
}

/** The options as Electron reads them, with its errors for those it refuses. */
export function readInterrupted (options: InterruptedOptions | undefined, now: number): Interrupted {
  const text = (value: unknown): string => typeof value === 'string' ? value : ''
  const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
  if (typeof options !== 'object' || options === null) throw new TypeError('createInterruptedDownload: options must be an object')
  const path = text(options.path)
  const urlChain = Array.isArray(options.urlChain) ? options.urlChain.map(String) : []
  const offset = count(options.offset)
  const length = count(options.length)
  if (path === '' || urlChain.length === 0 || length === 0) throw new Error('Must pass non-empty path, urlChain and length.')
  if (offset >= length) throw new Error('Must pass an offset value less than length.')
  return {
    path,
    urlChain,
    mimeType: text(options.mimeType),
    offset,
    length,
    lastModified: text(options.lastModified),
    eTag: text(options.eTag),
    startTime: typeof options.startTime === 'number' ? options.startTime : now / 1000
  }
}

/** Asks for `url` in the session, with these headers. */
export type Send = (url: string, init: { headers: Record<string, string>, signal: AbortSignal, cache: 'no-store' }) => Promise<Response>

/** Hands `session`'s listeners the interrupted item; settles once it is given out. */
export async function interruptedDownload (deps: DownloadDeps, session: EventEmitter, from: Interrupted, send: Send): Promise<void> {
  const clock = deps.clock ?? Date.now
  const url = from.urlChain[from.urlChain.length - 1]!
  const made: State = {
    url,
    chain: [...from.urlChain],
    filename: downloadName(url, '', undefined, from.mimeType),
    mime: from.mimeType,
    disposition: '',
    etag: from.eTag,
    modified: from.lastModified,
    total: from.length,
    received: from.offset,
    rate: 0,
    started: from.startTime,
    ended: 0,
    gesture: false,
    initiator: '',
    state: 'interrupted',
    paused: false,
    savePath: from.path,
    dialog: undefined,
    stop: new AbortController(),
    wake: () => {}
  }
  const item = new DownloadItem(made)
  const state = item[STATE]

  const finish = (ended: 'completed' | 'cancelled' | 'interrupted'): void => {
    state.state = ended
    state.paused = false
    state.ended = clock() / 1000
    if (ended === 'interrupted') state.again = again
    try {
      if (ended === 'interrupted') item.emit('updated', event(), 'interrupted')
      item.emit('done', event(), ended)
    } catch (error) { deps.report(error) }
  }

  const carryOn = async (): Promise<'completed' | 'cancelled' | 'interrupted'> => {
    const fs = deps.fs()
    if (fs === undefined) throw new Error(`no file system to save ${state.savePath} with`)
    const path = state.savePath
    await fs.mkdir(path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true })
    const kept = await fs.stat(path).then((stats) => stats.size, () => 0)
    // A weak tag says nothing of the bytes, so it cannot vouch for those kept.
    const validator = state.etag !== '' && !state.etag.startsWith('W/') ? state.etag : state.modified
    let from = validator !== '' && kept >= state.received ? state.received : 0
    const ask = async (start: number): Promise<Response> => await send(url, {
      headers: start === 0 ? {} : { Range: `bytes=${start}-`, 'If-Range': validator },
      signal: state.stop.signal,
      cache: 'no-store'
    })
    let response = await ask(from)
    if (response.status === 416 && from > 0) response = await ask(from = 0)
    const range = /^bytes (\d+)-\d+\/(\d+|\*)/.exec(response.headers.get('content-range') ?? '')
    const rest = response.status === 206 && from > 0 && range !== null && Number(range[1]) === from
    if (!rest && response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      return 'interrupted'
    }
    if (rest) {
      await fs.truncate(path, from)
      if (range[2] !== '*') state.total = Number(range[2])
    } else {
      from = 0
      state.etag = response.headers.get('etag') ?? ''
      state.modified = response.headers.get('last-modified') ?? ''
      state.total = response.headers.get('content-encoding') === null ? Number(response.headers.get('content-length')) || 0 : 0
    }
    state.received = from
    const file = await fs.open(path, rest ? 'a' : 'w')
    const began = clock()
    try {
      for await (const part of partsOf(response, state.stop.signal)) {
        while (state.paused) await new Promise<void>((resolve) => { state.wake = resolve })
        if (state.state !== 'progressing') break
        await writeWhole(file, part)
        state.received += part.length
        state.rate = Math.round((state.received - from) * 1000 / Math.max(1, clock() - began))
        item.emit('updated', event(), 'progressing')
      }
    } finally {
      await file.close()
    }
    if (state.state !== 'progressing') return 'cancelled'
    return state.total === 0 || state.received >= state.total ? 'completed' : 'interrupted'
  }

  // Cancelled, the part kept goes with it, as Chromium drops it.
  const drop = async (): Promise<void> => { await deps.fs()?.rm(state.savePath, { force: true }) }

  const again: NonNullable<State['again']> = {
    resume () {
      state.again = undefined
      state.state = 'progressing'
      state.ended = 0
      state.stop = new AbortController()
      void carryOn()
        .catch((error: unknown) => {
          if (state.state === 'cancelled') return 'cancelled' as const
          deps.report(error)
          return 'interrupted' as const
        })
        .then(async (ended) => {
          if (ended === 'cancelled') await drop()
          finish(ended)
        })
        .catch(deps.report)
    },
    cancel () {
      state.again = undefined
      state.state = 'cancelled'
      void drop().catch(deps.report).then(() => { finish('cancelled') })
    }
  }
  state.again = again

  // Never within the call that made it.
  await Promise.resolve()
  const asked = event()
  try { session.emit('will-download', asked, item, null) } catch (error) { deps.report(error) }
  if (asked.defaultPrevented) item.cancel()
}
