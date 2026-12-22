// An accelerator string (`'CmdOrCtrl+Shift+I'`) read as Electron reads it on Linux, and whether a key press is it.

export interface Accelerator {
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
  /** A `KeyboardEvent.key`, in lower case, or a numeric pad's `code`. */
  readonly key: string
}

export interface KeyPress {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly metaKey: boolean
  getModifierState?: (name: string) => boolean
}

const MODIFIERS: Readonly<Record<string, 'ctrl' | 'alt' | 'shift' | 'meta'>> = {
  control: 'ctrl', ctrl: 'ctrl', commandorcontrol: 'ctrl', cmdorctrl: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift',
  command: 'meta', cmd: 'meta', super: 'meta', meta: 'meta'
}

const NAMED: Readonly<Record<string, string>> = {
  plus: '+', space: ' ', tab: 'tab', backspace: 'backspace', delete: 'delete', insert: 'insert', return: 'enter', enter: 'enter', up: 'arrowup',
  down: 'arrowdown', left: 'arrowleft', right: 'arrowright', home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown', escape: 'escape',
  esc: 'escape', capslock: 'capslock', numlock: 'numlock', scrolllock: 'scrolllock', printscreen: 'printscreen', volumeup: 'audiovolumeup',
  volumedown: 'audiovolumedown', volumemute: 'audiovolumemute', medianexttrack: 'mediatracknext', mediaprevioustrack: 'mediatrackprevious',
  mediastop: 'mediastop', mediaplaypause: 'mediaplaypause', numdec: 'numpaddecimal', numadd: 'numpadadd', numsub: 'numpadsubtract',
  nummult: 'numpadmultiply', numdiv: 'numpaddivide'
}

/** `undefined` for what no key press can be: an unknown key, or nothing but modifiers. */
export function parseAccelerator (text: string): Accelerator | undefined {
  const parsed = { ctrl: false, alt: false, shift: false, meta: false, key: '' }
  const parts = String(text).toLowerCase().split('+')
  // `Ctrl++` ends in two empty parts: the key is `+`.
  if (parts.length > 1 && parts.at(-1) === '' && parts.at(-2) === '') parts.splice(-2, 2, 'plus')
  for (const part of parts) {
    const modifier = MODIFIERS[part]
    if (modifier !== undefined) { parsed[modifier] = true; continue }
    if (parsed.key !== '') return undefined
    const digit = /^num(\d)$/.exec(part)?.[1]
    const key = digit !== undefined ? `numpad${digit}` : NAMED[part] ?? (part.length === 1 || /^f([1-9]|1\d|2[0-4])$/.test(part) ? part : undefined)
    if (key === undefined) return undefined
    parsed.key = key
  }
  return parsed.key === '' ? undefined : parsed
}

export function matches (accelerator: Accelerator, press: KeyPress): boolean {
  // AltGr reads as Ctrl+Alt on some systems, and types a character.
  if (press.ctrlKey && press.altKey && press.getModifierState?.('AltGraph') === true) return false
  const { ctrl, alt, shift, meta, key } = accelerator
  if (ctrl !== press.ctrlKey || alt !== press.altKey || meta !== press.metaKey) return false
  const pressed = press.key.toLowerCase()
  if (key.startsWith('numpad')) return shift === press.shiftKey && press.code.toLowerCase() === key
  // A symbol may need Shift to be typed (`+`), so Shift counts only where the accelerator names it.
  if (key.length === 1 && !/[a-z0-9 ]/.test(key)) return pressed === key && (!shift || press.shiftKey)
  if (shift !== press.shiftKey) return false
  if (pressed === key) return true
  if (!/^[a-z0-9]$/.test(key)) return false
  // With Shift a digit types a symbol, and with a modifier a layout with no Latin letters still has them on these keys.
  const onKey = press.code.toLowerCase() === (/\d/.test(key) ? `digit${key}` : `key${key}`)
  return onKey && (/\d/.test(key) ? shift : (ctrl || alt) && !/^[a-z]$/.test(pressed))
}

const SHOWN: Readonly<Record<string, string>> = {
  ' ': 'Space', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', escape: 'Esc', delete: 'Del', pageup: 'Page Up',
  pagedown: 'Page Down'
}

/** The text a menu shows beside an item, in GTK's order. */
export function acceleratorText (accelerator: Accelerator): string {
  const { ctrl, alt, shift, meta, key } = accelerator
  const name = SHOWN[key] ?? (key.length === 1 || /^f\d/.test(key) ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1))
  return [shift ? 'Shift' : '', ctrl ? 'Ctrl' : '', alt ? 'Alt' : '', meta ? 'Super' : '', name].filter((part) => part !== '').join('+')
}
