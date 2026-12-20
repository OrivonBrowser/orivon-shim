// `stream/promises` module target (module-map.ts): the page's `stream`
// pipeline and finished, returning promises instead of taking a callback.
// The package under them takes streams only and knows no AbortSignal, so a generator or async
// function stage and an options object (`{ signal }`, `{ end }`) are refused by name before it
// sees a stream, as is `{ signal }` given to `finished`; the streams are left as they were.

import { finished as finishedCallback, pipeline as pipelineCallback } from 'stream'
import { refuseShim } from '../errors.js'
import { pinNames } from '../pin-names.js'
import { nodeModule } from './module-proxy.js'

type Callback = (error?: Error | null) => void

function refused (api: string, what: string, instead: string): Promise<never> {
  return Promise.reject(refuseShim(`stream/promises.${api}`, 'unimplemented', `stream/promises.${api} does not take ${what}: the stream package under it takes streams only. ${instead}`))
}

const isStream = (value: object): boolean => typeof (value as { pipe?: unknown }).pipe === 'function' || typeof (value as { on?: unknown }).on === 'function'

/** An object that is no stream, no array and no iterable: what Node's pipeline reads as its options. */
function isOptions (value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isStream(value) &&
    !(Symbol.iterator in value) && !(Symbol.asyncIterator in value)
}

const isStageFunction = (value: unknown): boolean => typeof value === 'function' && !isStream(value)

export function pipeline (...streams: unknown[]): Promise<void> {
  if (streams.flat().some(isStageFunction)) {
    return refused('pipeline', 'a generator or async function as a stage', 'Wrap it in a stream: Readable.from for a source, a Transform for a stage.')
  }
  if (streams.length > 1 && isOptions(streams[streams.length - 1])) {
    return refused('pipeline', 'an options object ({ signal } or { end })', 'End the pipeline by destroying a stream of it.')
  }
  return new Promise((resolve, reject) => {
    const done: Callback = (error) => { if (error !== null && error !== undefined) reject(error); else resolve() }
    Reflect.apply(pipelineCallback, undefined, [...streams, done])
  })
}

interface StreamState { _readableState?: { endEmitted?: boolean }, _writableState?: { finished?: boolean } }

/** readable-stream 3's finished waits for an event, so it never calls back for a stream already done; Node's resolves at once. */
function alreadyFinished (stream: unknown): boolean {
  const { _readableState: readable, _writableState: writable } = (stream ?? {}) as StreamState
  if (readable === undefined && writable === undefined) return false
  return (readable === undefined || readable.endEmitted === true) && (writable === undefined || writable.finished === true)
}

export function finished (stream: unknown, options?: object): Promise<void> {
  if ((options as { signal?: unknown } | undefined)?.signal !== undefined) {
    return refused('finished', '{ signal }', 'Stop waiting by destroying the stream.')
  }
  if (alreadyFinished(stream)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const done: Callback = (error) => { if (error !== null && error !== undefined) reject(error); else resolve() }
    Reflect.apply(finishedCallback, undefined, options === undefined ? [stream, done] : [stream, options, done])
  })
}

// A bundle renames bindings (`finished2`, a letter when minified), so Node's names are pinned as strings.
export default pinNames(nodeModule('stream/promises', { pipeline, finished }), { finished: 'finished', pipeline: 'pipeline' })
