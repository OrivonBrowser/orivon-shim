// `_stream_duplex` module target (module-map.ts): Node's legacy name for `stream.Duplex`, the class itself, with the
// statics of it Node lists as named exports.

import { Duplex } from 'stream'

const statics = Duplex as unknown as Record<string, unknown>

export const { fromWeb, toWeb, from } = statics

export default Duplex
