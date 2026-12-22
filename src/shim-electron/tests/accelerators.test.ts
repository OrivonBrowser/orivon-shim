// An accelerator string read as Electron reads it on Linux, and the key presses that are it.

import { describe, expect, it } from 'vitest'
import { acceleratorText, matches, parseAccelerator, type KeyPress } from '../accelerators.js'

const press = (key: string, code = '', mods: Partial<KeyPress> = {}): KeyPress => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods })
const is = (text: string, event: KeyPress): boolean => {
  const parsed = parseAccelerator(text)
  return parsed !== undefined && matches(parsed, event)
}

describe('accelerators', () => {
  it('CmdOrCtrl is Ctrl, and every modifier must match', () => {
    expect(is('CmdOrCtrl+O', press('o', 'KeyO', { ctrlKey: true }))).toBe(true)
    expect(is('CommandOrControl+Shift+I', press('I', 'KeyI', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(is('CmdOrCtrl+O', press('o', 'KeyO', { metaKey: true }))).toBe(false)
    expect(is('CmdOrCtrl+O', press('O', 'KeyO', { ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(is('Alt+F4', press('F4', 'F4', { altKey: true }))).toBe(true)
  })

  it('named keys, symbols that need Shift, and shifted digits', () => {
    expect(is('F11', press('F11'))).toBe(true)
    expect(is('CmdOrCtrl+Plus', press('+', 'Equal', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(is('Ctrl++', press('+', 'NumpadAdd', { ctrlKey: true }))).toBe(true)
    expect(is('CmdOrCtrl+-', press('-', 'Minus', { ctrlKey: true }))).toBe(true)
    expect(is('Ctrl+Shift+1', press('!', 'Digit1', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(is('num1', press('1', 'Numpad1'))).toBe(true)
    expect(is('Esc', press('Escape'))).toBe(true)
  })

  it('a layout with no Latin letters keeps them on their keys, and AltGr is not Ctrl+Alt', () => {
    expect(is('Ctrl+S', press('ы', 'KeyS', { ctrlKey: true }))).toBe(true)
    expect(is('Ctrl+Z', press('y', 'KeyZ', { ctrlKey: true }))).toBe(false)
    expect(is('Ctrl+Alt+E', press('e', 'KeyE', { ctrlKey: true, altKey: true, getModifierState: () => true }))).toBe(false)
  })

  it('what no key press can be parses to nothing', () => {
    expect([parseAccelerator('Ctrl'), parseAccelerator('Ctrl+Nope'), parseAccelerator('A+B')]).toEqual([undefined, undefined, undefined])
  })

  it('is written as a menu shows it', () => {
    const text = (given: string): string => acceleratorText(parseAccelerator(given) as NonNullable<ReturnType<typeof parseAccelerator>>)
    expect([text('CmdOrCtrl+Shift+i'), text('F11'), text('CmdOrCtrl+Plus'), text('Alt+Left')]).toEqual(['Shift+Ctrl+I', 'F11', 'Ctrl++', 'Alt+Left'])
  })
})
