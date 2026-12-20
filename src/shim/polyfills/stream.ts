// `stream` module target (module-map.ts): stream-browserify over readable-stream 3, with the package's own object as
// the default export. No Proxy and no copy: `require('stream')`, `require('node:stream')` and an import's default are
// that one object for every caller, and its classes keep the identity apps subclass and compare. A member the package
// lacks reads `undefined`, as `support.json` says.
//
// One correction: readable-stream's browser build has no `Readable.from` (the file its `browser` field names only
// throws), so stream-from.ts gives it one, set on the class itself before any caller reads it.

import streamBrowserify from 'stream-browserify'
import { pinNames } from '../pin-names.js'
import { readableFrom, type FromReadableClass } from './stream-from.js'

const { Readable: PackageReadable } = streamBrowserify
PackageReadable.from = function (iterable: unknown, options?: object) {
  return readableFrom(PackageReadable as unknown as FromReadableClass, iterable, options) as unknown as InstanceType<typeof PackageReadable>
} as typeof PackageReadable.from

export const { Duplex, PassThrough, Readable, Stream, Transform, Writable, addAbortSignal, duplexPair, finished, getDefaultHighWaterMark, isErrored, isReadable, isWritable, pipeline, promises, setDefaultHighWaterMark } = streamBrowserify

/** Node's names that @types/node leaves off the module object. The package has none of them. */
type Untyped = 'compose' | 'destroy' | 'isDestroyed' | 'isDisturbed' | '_isArrayBufferView' | '_isUint8Array' | '_uint8ArrayToBuffer'
const untyped = streamBrowserify as unknown as Record<Untyped, undefined>
export const { compose, destroy, isDestroyed, isDisturbed, _isArrayBufferView, _isUint8Array, _uint8ArrayToBuffer } = untyped

// Node's names for the package's classes and functions, pinned as strings because a bundle renames bindings. The object
// stays the package's own; `Stream.Readable` and the rest are the same functions as these.
export default pinNames(streamBrowserify, {
  Duplex: 'Duplex',
  PassThrough: 'PassThrough',
  Readable: 'Readable',
  'Readable#_undestroy': '_undestroy',
  'Readable#destroy': 'destroy',
  'Readable.ReadableState': 'ReadableState',
  'Readable._fromList': '_fromList',
  Stream: 'Stream',
  Transform: 'Transform',
  Writable: 'Writable',
  'Writable#_undestroy': '_undestroy',
  'Writable#destroy': 'destroy',
  'Writable#setDefaultEncoding': 'setDefaultEncoding',
  'Writable.WritableState': 'WritableState',
  finished: 'finished',
  pipeline: 'pipeline'
})
