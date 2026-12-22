// Which keys an accelerator leaves alone, beside what Electron did with each in a text field, a `contenteditable` and
// the page (tests/facts/menu-keys.cjs).

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { keptFromMenu, typedInField } from '../menu-editing.js'

const facts = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as {
  facts: { 'menu-keys': { editable: Record<string, string>, field: Record<string, string>, plain: Record<string, string> } }
}).facts['menu-keys']

interface Where { readonly nodeName: string, readonly type?: string, readonly isContentEditable?: boolean, readonly undo?: boolean }

function press (combo: string, where: Where): KeyboardEvent {
  const parts = combo.split('+')
  const name = parts.pop() as string
  const key = ({ Left: 'ArrowLeft', A: 'a' } as Record<string, string>)[name] ?? (parts.includes('Ctrl') && name.length === 1 ? name.toLowerCase() : name)
  const target = { ...where, ownerDocument: { queryCommandEnabled: (command: string) => command === 'undo' && where.undo === true } }
  return { key, ctrlKey: parts.includes('Ctrl'), shiftKey: parts.includes('Shift'), altKey: false, metaKey: false, target, composedPath: () => [target] } as unknown as KeyboardEvent
}

const PLACES: Record<string, Where> = {
  i: { nodeName: 'INPUT', type: 'text', undo: true },
  t: { nodeName: 'TEXTAREA', undo: true },
  e: { nodeName: 'DIV', isContentEditable: true, undo: true },
  // Loaded again before these presses: nothing to undo.
  p: { nodeName: 'P' }
}

/** A role's accelerator that is the app's own runs the role whatever the field: the host's, not this module's. */
const ROLE_KEYS = new Set(['F2', 'F3', 'F4'])

describe('an accelerator beside what the key already does', () => {
  it('runs or not as in Electron, wherever the focus is', () => {
    const rows = [
      ...Object.entries(facts.editable).map(([combo, answer]) => ['e', combo, !answer.startsWith('-')] as const),
      ...Object.entries(facts.field).map(([name, answer]) => [name.split(' ')[0] as string, name.split(' ')[1] as string, !answer.startsWith('-')] as const),
      ...Object.entries(facts.plain).map(([combo, answer]) => ['p', combo, answer !== '-'] as const)
    ].filter(([, combo]) => !ROLE_KEYS.has(combo) && combo !== 'F9')
    const differ = rows.filter(([place, combo, ran]) => keptFromMenu(press(combo, PLACES[place] as Where)) === ran)
    expect(rows.length).toBeGreaterThan(30)
    expect(differ).toEqual([])
  })

  it('types the character, the Enter or the Escape into the field it runs in', () => {
    const typed = (combo: string, place: string): boolean => typedInField(press(combo, PLACES[place] as Where))
    expect([typed('A', 'i'), typed('Enter', 't'), typed('Escape', 'i'), typed('A', 'p'), typed('Ctrl+K', 'i')]).toEqual([true, true, true, false, false])
    expect(typed('A', 'i') && typedInField({ ...press('A', { nodeName: 'INPUT', type: 'checkbox' }) } as KeyboardEvent)).toBe(false)
  })
})
