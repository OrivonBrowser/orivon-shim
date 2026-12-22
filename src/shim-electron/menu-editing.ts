// Which key presses an accelerator leaves alone, as Electron on Linux does: the ones a text field or a
// `contenteditable` edits with, and the ones the page has a use for anywhere (the `menu-keys` case of the recorded
// facts). A key left alone is not taken from the browser either.

const NOT_TEXT: ReadonlySet<string> = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'])

interface Target {
  readonly nodeName?: string
  readonly type?: string
  readonly isContentEditable?: boolean
  readonly ownerDocument?: { queryCommandEnabled?: (command: string) => boolean } | null
}

/** Where the press landed, inside an open shadow root too. */
const targetOf = (event: Event): Target => (event.composedPath?.()[0] ?? event.target ?? {}) as Target

function fieldKind (target: Target): 'line' | 'lines' | undefined {
  if (target.isContentEditable === true || target.nodeName === 'TEXTAREA') return 'lines'
  return target.nodeName === 'INPUT' && !NOT_TEXT.has(target.type ?? '') ? 'line' : undefined
}

const can = (target: Target, command: 'undo' | 'redo'): boolean => {
  try { return target.ownerDocument?.queryCommandEnabled?.(command) === true } catch { return false }
}

/** The press is the field's or the page's own: the item of an accelerator it matches does not run. */
export function keptFromMenu (event: KeyboardEvent): boolean {
  const target = targetOf(event)
  const kind = fieldKind(target)
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  if (event.altKey || event.metaKey) return false
  if (key === 'Tab') return true
  if (event.ctrlKey) {
    if (key === 'a' || key === 'c' || key === 'x' || key === 'v' || key === 'Insert') return true
    if (key === 'z') return can(target, event.shiftKey ? 'redo' : 'undo')
    if (key === 'y') return can(target, 'redo')
  } else if (event.shiftKey && (key === 'Insert' || key === 'Delete')) {
    return true
  }
  if (kind === undefined) return false
  if (key === 'Delete' || key === 'Backspace' || key === 'Home' || key === 'End' || key.startsWith('Arrow')) return true
  return kind === 'lines' && (key === 'PageUp' || key === 'PageDown')
}

/** The press types into the field it landed in: an accelerator runs, and the character is typed as well. */
export function typedInField (event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey || (event.key.length !== 1 && event.key !== 'Enter' && event.key !== 'Escape')) return false
  return fieldKind(targetOf(event)) !== undefined
}

/** A key that is part of a composition: the input method's, never the menu's. */
export const composing = (event: KeyboardEvent): boolean => event.isComposing === true || event.key === 'Process' || event.keyCode === 229
