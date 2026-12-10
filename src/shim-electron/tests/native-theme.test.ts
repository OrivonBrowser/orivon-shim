// `nativeTheme`: the person's colour scheme, as the page's media queries tell it.

import { describe, expect, it } from 'vitest'
import { createNativeTheme } from '../native-theme.js'

/** A `matchMedia` whose queries a test turns on and off; a change calls the listeners of that query. */
function media (on: string[] = []) {
  const matching = new Set(on)
  const listeners = new Map<string, Array<() => void>>()
  return {
    matchMedia: (query: string) => ({
      get matches () { return matching.has(query) },
      addEventListener: (_type: string, listener: () => void) => { listeners.set(query, [...listeners.get(query) ?? [], listener]) }
    }),
    set: (query: string, value: boolean) => {
      if (value) matching.add(query); else matching.delete(query)
      for (const listener of listeners.get(query) ?? []) listener()
    }
  }
}

const DARK = '(prefers-color-scheme: dark)'

describe('nativeTheme', () => {
  it('shouldUseDarkColors follows the person\'s colour scheme, and updated fires when it changes', () => {
    const page = media()
    const nativeTheme = createNativeTheme(page)
    const seen: boolean[] = []
    nativeTheme.on('updated', () => { seen.push(nativeTheme.shouldUseDarkColors) })
    expect(nativeTheme.shouldUseDarkColors).toBe(false)
    page.set(DARK, true)
    expect([nativeTheme.shouldUseDarkColors, nativeTheme.shouldUseDarkColorsForSystemIntegratedUI, seen]).toEqual([true, true, [true]])
    page.set(DARK, false)
    expect(seen).toEqual([true, false])
  })

  it('themeSource is kept and decides shouldUseDarkColors until it is system again; updated fires when the answer changes', () => {
    const nativeTheme = createNativeTheme(media([DARK]))
    let updates = 0
    nativeTheme.on('updated', () => { updates++ })
    expect([nativeTheme.themeSource, nativeTheme.shouldUseDarkColors]).toEqual(['system', true])
    nativeTheme.themeSource = 'light'
    expect([nativeTheme.themeSource, nativeTheme.shouldUseDarkColors, updates]).toEqual(['light', false, 1])
    nativeTheme.themeSource = 'light'
    expect(updates).toBe(1)
    nativeTheme.themeSource = 'dark'
    nativeTheme.themeSource = 'system'
    expect([nativeTheme.shouldUseDarkColors, nativeTheme.shouldUseDarkColorsForSystemIntegratedUI, updates]).toEqual([true, true, 2])
    expect(() => { nativeTheme.themeSource = 'sepia' as never }).toThrow(TypeError)
  })

  it('the other answers follow their own media queries', () => {
    const nativeTheme = createNativeTheme(media(['(forced-colors: active)', '(prefers-contrast: more)', '(prefers-reduced-transparency: reduce)']))
    expect([nativeTheme.inForcedColorsMode, nativeTheme.shouldUseHighContrastColors, nativeTheme.prefersReducedTransparency, nativeTheme.shouldUseInvertedColorScheme])
      .toEqual([true, true, true, false])
  })

  it('in a realm with no matchMedia every answer is false and a listener is kept', () => {
    const nativeTheme = createNativeTheme({})
    expect([nativeTheme.shouldUseDarkColors, nativeTheme.shouldUseHighContrastColors]).toEqual([false, false])
    expect(nativeTheme.on('updated', () => {}).listenerCount('updated')).toBe(1)
  })
})
