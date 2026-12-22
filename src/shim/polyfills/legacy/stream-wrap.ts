// `_stream_wrap` module target (module-map.ts): Node's module is `JSStreamSocket`, which wraps a JavaScript stream in the
// handle of a libuv socket and prints DEP0125 when it loads. A page has no handle to wrap, so the function refuses by name
// when it is called or constructed.

import { refuseShim } from '../../errors.js'

export default function JSStreamSocket (_stream?: unknown): never {
  throw refuseShim('_stream_wrap', 'not-applicable', '_stream_wrap wraps a JavaScript stream in the handle of a libuv socket, and a page has no such handle: use the stream itself, or net.Socket over orivon.net.')
}
