// The number of terminal columns a string takes, as Node 24.11.1 counts them with ICU (what `util.inspect` groups array
// entries by and what `readline` places the cursor by), and the removal of the ANSI escape sequences a string may hold.
// The function is util-inspect-width.ts's: ICU's answer for each code point is read from a table, never computed.

export { getStringWidth, stripVTControlCharacters } from './util-inspect-width.js'
