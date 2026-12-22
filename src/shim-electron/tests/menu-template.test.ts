// `Menu.buildFromTemplate`'s order and separators, and what the menu calls throw for, beside what Electron answered for
// the same templates (tests/facts/menu-template.cjs).

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { createMenus } from '../menu.js'

const facts = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as {
  facts: { 'menu-template': { orders: Record<string, unknown>, throws: Record<string, string> } }
}).facts['menu-template']
const { templates } = createRequire(import.meta.url)('./facts/menu-template.cjs') as { templates: Record<string, any[]> }

const shape = (menu: any): unknown => menu.items.map((item: any) => item.submenu ? [item.id, shape(item.submenu)] : item.type === 'separator' ? '-' : item.id)

const thrown = (run: () => unknown): string | null => {
  try { run(); return null } catch (error) { return `${(error as Error).constructor.name}: ${(error as Error).message}` }
}

describe('a menu template', () => {
  it('is ordered and cleared of extra separators as Electron orders it', () => {
    const { Menu } = createMenus()
    const built = Object.fromEntries(Object.entries(templates).map(([name, template]) => [name, shape(Menu.buildFromTemplate(structuredClone(template)))]))
    expect(built).toEqual(facts.orders)
  })

  it('and the menu calls throw what Electron throws', () => {
    const { Menu, MenuItem } = createMenus()
    const one = (): any => new MenuItem({ label: 'x' })
    expect({
      setApplicationMenu: thrown(() => { (Menu.setApplicationMenu as (menu: unknown) => void)(5) }),
      popup: thrown(() => { (new Menu().popup as (options: unknown) => void).call(new Menu(), 5) }),
      insertPast: thrown(() => { new Menu().insert(5, one()) }),
      insertBefore: thrown(() => { new Menu().insert(-1, one()) }),
      noLabel: thrown(() => Menu.buildFromTemplate([{ type: 'checkbox' }]))
    }).toEqual(facts.throws)
  })
})
