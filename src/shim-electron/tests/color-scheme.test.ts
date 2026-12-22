// `nativeTheme.themeSource` as the page sees it: its media rules, its `matchMedia` and its root.

import { describe, expect, it } from 'vitest'
import { rewriteQuery } from '../color-scheme.js'
import { createNativeTheme } from '../native-theme.js'
import facts from '../../../scripts/data/electron-facts.json'

const DARK = '(prefers-color-scheme: dark)'

/** A page of a person whose scheme is light, with one linked sheet. */
function page () {
  const media = { mediaText: DARK }
  const other = { mediaText: '(min-width: 100px)' }
  const linked = { mediaText: `screen and ${DARK}` }
  const sheet = { media: linked, cssRules: [{ media, cssRules: [] }, { media: other, cssRules: [] }] }
  const root = { style: { colorScheme: '' } }
  const truth = (query: string): boolean => query.includes('(min-width: 0px)') || (query === '(prefers-color-scheme: light)')
  const realm = {
    // orivon:locked-global -- a test's own event target
    matchMedia: (query: string) => Object.assign(Object.create(Object.defineProperty(new EventTarget(), 'matches', { configurable: true, get: () => truth(query) })), { media: query }) as EventTarget & { matches: boolean, media: string },
    document: { styleSheets: [sheet], adoptedStyleSheets: [], documentElement: root, addEventListener: () => {}, removeEventListener: () => {} }
  }
  return { realm, media, other, linked, root }
}

describe('themeSource on the page', () => {
  it('rewrites the rules that ask for the scheme and the root\'s color-scheme, and puts them back for system', () => {
    const { realm, media, other, linked, root } = page()
    const theme = createNativeTheme(realm as never)
    theme.themeSource = 'dark'
    expect([media.mediaText, linked.mediaText, other.mediaText, root.style.colorScheme]).toEqual(['(min-width: 0px)', 'screen and (min-width: 0px)', '(min-width: 100px)', 'dark'])
    theme.themeSource = 'light'
    expect(media.mediaText).toBe('(min-width: 9999999px)')
    theme.themeSource = 'system'
    expect([media.mediaText, linked.mediaText, root.style.colorScheme]).toEqual([DARK, `screen and ${DARK}`, ''])
  })

  it('tells a matchMedia list of the scheme chosen, as a window of Electron reads it', () => {
    const { realm } = page()
    const theme = createNativeTheme(realm as never)
    const list = realm.matchMedia(DARK)
    const seen: boolean[] = []
    list.addEventListener('change', (event) => { seen.push((event as Event & { matches: boolean }).matches) })
    theme.themeSource = 'dark'
    expect([list.matches, theme.shouldUseDarkColors]).toEqual(facts.facts.system.theme.dark.slice(0, 2))
    theme.themeSource = 'system'
    expect([list.matches, seen]).toEqual([false, [true, false]])
  })

  it('leaves a query that does not ask for the scheme alone', () => {
    expect(rewriteQuery('(prefers-color-scheme)', 'light')).toBe('(min-width: 0px)')
    expect(rewriteQuery('(min-width: 1px)', 'dark')).toBe('(min-width: 1px)')
  })
})
