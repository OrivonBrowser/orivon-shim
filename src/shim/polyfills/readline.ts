// `readline` module target (module-map.ts): Node 24.11.1's `readline`: the interface that reads a stream line by line and,
// over a terminal, edits a line (readline-interface.ts), the cursor and screen functions (readline-callbacks.ts),
// `emitKeypressEvents` (readline-keypress.ts) and `promises`, which is the module `readline/promises` itself
// (readline-promises.ts). As in Node the module is a plain object of its members, so a name it does not have reads
// `undefined`.

import { clearLine, clearScreenDown, cursorTo, moveCursor } from './readline-callbacks.js'
import { Interface, createInterface } from './readline-interface.js'
import { emitKeypressEvents } from './readline-keypress.js'
import promises from './readline-promises.js'
import { pinNames } from '../pin-names.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/readline.js'

export { Interface, clearLine, clearScreenDown, createInterface, cursorTo, emitKeypressEvents, moveCursor, promises }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({
  Interface,
  clearLine,
  clearScreenDown,
  createInterface,
  cursorTo,
  emitKeypressEvents,
  moveCursor,
  promises
}, {
  'Interface#question': 'question',
  clearLine: 'clearLine',
  clearScreenDown: 'clearScreenDown',
  cursorTo: 'cursorTo',
  emitKeypressEvents: 'emitKeypressEvents',
  moveCursor: 'moveCursor'
})
