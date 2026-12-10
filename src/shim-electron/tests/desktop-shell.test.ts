import { describe, expect, it } from 'vitest'
import { Menu, Tray } from '../desktop-shell.js'
import { ElectronShimError } from '../errors.js'

describe('desktop-shell refusals', () => {
  it('Menu throws a named desktop-shell error on construction and on its common static entry points', () => {
    expect(() => new Menu()).toThrow(ElectronShimError)
    expect(() => Menu.buildFromTemplate([])).toThrow(ElectronShimError)
    expect(() => Menu.setApplicationMenu(null)).toThrow(ElectronShimError)
    expect(() => Menu.getApplicationMenu()).toThrow(ElectronShimError)
    try {
      // eslint-disable-next-line no-new
      new Menu()
    } catch (error) {
      expect((error as ElectronShimError).reason).toBe('desktop-shell')
      expect((error as ElectronShimError).api).toBe('Menu')
    }
  })

  it('Tray throws a named desktop-shell error on construction', () => {
    expect(() => new Tray()).toThrow(ElectronShimError)
    try {
      // eslint-disable-next-line no-new
      new Tray()
    } catch (error) {
      expect((error as ElectronShimError).reason).toBe('desktop-shell')
    }
  })

  it('every refusal names an app running inside its own tab as the reason, not a generic message', () => {
    try {
      // eslint-disable-next-line no-new
      new Tray()
      throw new Error('expected a throw')
    } catch (error) {
      expect((error as ElectronShimError).message).toMatch(/tab/i)
    }
  })
})
