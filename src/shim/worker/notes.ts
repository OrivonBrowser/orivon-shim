// What the host has to say of a program (where it crashed, what it does otherwise than Linux) belongs on the console of the page
// that started it, where a developer looks. In Orivon a program's Worker lives in a hidden page, whose console nobody sees: its
// lines cross to the starting page as `note` messages (./protocol.ts), and never go to a descriptor of the program's.

import type { FromWorker, NoteLevel } from './protocol.js'

const LEVELS: readonly NoteLevel[] = ['error', 'warn', 'info', 'log', 'debug']
/** The longest line that crosses: a stack of an engine, and some. */
const MOST = 16_384

/** Set on the global object of a realm whose own console is not the page's: a fork, which hands what it is told on. */
const NOTES = Symbol.for('orivon.notes')
type Tell = (level: NoteLevel, text: string) => void

function textOf (part: unknown): string {
  if (typeof part === 'string') return part
  if (part instanceof Error) return part.stack ?? String(part)
  try { return String(part) } catch { return typeof part }
}

/** Has every line of `target`, the console of a program's Worker, told to its parent. */
export function consoleToParent (post: (message: FromWorker) => void, target: Pick<Console, NoteLevel> = console): void {
  for (const level of LEVELS) target[level] = (...parts: unknown[]) => { post({ type: 'note', level, text: parts.map(textOf).join(' ').slice(0, MOST) }) }
}

/** In a fork, whose console is its stdout and stderr: what is said of a program it starts goes on to the page. */
export function notesToParent (post: (message: FromWorker) => void): void {
  const tell: Tell = (level, text) => { post({ type: 'note', level, text }) }
  ;(globalThis as unknown as Record<symbol, Tell>)[NOTES] = tell
}

/** Says a line that crossed on this realm's console, or hands it on. */
export function sayNote ({ level, text }: { readonly level: NoteLevel, readonly text: string }): void {
  const tell = (globalThis as unknown as Record<symbol, Tell | undefined>)[NOTES]
  if (tell !== undefined) tell(level, text)
  else if (LEVELS.includes(level)) console[level](text)
}
