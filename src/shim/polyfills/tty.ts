// `tty` module target (module-map.ts): an app has no terminal, so isatty is
// false for every descriptor, which is what libraries read to decide not to
// colour their output or ask for a prompt. The stream classes refuse by name.

import { otherTtyMember } from './module-refusals.js'
import { nodeModule } from './module-proxy.js'

export function isatty (_fd?: number): boolean {
  return false
}

export class ReadStream {
  constructor () { throw otherTtyMember('ReadStream') }
}

export class WriteStream {
  constructor () { throw otherTtyMember('WriteStream') }
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/tty.js'

export default nodeModule('tty', { isatty, ReadStream, WriteStream }, otherTtyMember)
