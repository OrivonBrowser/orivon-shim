// `_stream_readable` module target (module-map.ts): Node's legacy name for `stream.Readable`, the class itself, with the
// statics of it Node lists as named exports.

import { Readable } from 'stream'

const statics = Readable as unknown as Record<string, unknown>

export const { ReadableState, _fromList, from, fromWeb, toWeb, wrap } = statics

export default Readable
