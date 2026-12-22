// `_stream_writable` module target (module-map.ts): Node's legacy name for `stream.Writable`, the class itself, with the
// statics of it Node lists as named exports.

import { Writable } from 'stream'

const statics = Writable as unknown as Record<string, unknown>

export const { WritableState, fromWeb, toWeb } = statics

export default Writable
