// `readline` module target (module-map.ts): Node 24.11.1's `readline`: the interface that reads a stream line by line and,
// over a terminal, edits a line (readline-interface.ts), the cursor and screen functions (readline-callbacks.ts) and
// `emitKeypressEvents` (readline-keypress.ts). As in Node the module is a plain object of its members, so a name it does
// not have reads `undefined`.

import { clearLine, clearScreenDown, cursorTo, moveCursor } from './readline-callbacks.js'
import { Interface, createInterface } from './readline-interface.js'
import { emitKeypressEvents } from './readline-keypress.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/readline.js'

export { Interface, clearLine, clearScreenDown, createInterface, cursorTo, emitKeypressEvents, moveCursor }

export default {
  Interface,
  clearLine,
  clearScreenDown,
  createInterface,
  cursorTo,
  emitKeypressEvents,
  moveCursor,
  // The `promises` member (the `readline/promises` module) goes after this line.
}
