// `nativeTheme`: the person's colour scheme, as the page's media queries tell it.
//
// `shouldUseDarkColors` follows `prefers-color-scheme` while `themeSource` is `system`; an app that sets `themeSource`
// to `light` or `dark` gets that answer back instead, and the page follows it as far as a page can (`color-scheme.ts`). `updated` fires when one of the answers changes, whether the
// person changed their settings or the app set `themeSource`. A realm with no `matchMedia` answers `false` throughout.

import { createColorScheme, type SchemeRealm } from './color-scheme.js'
import { EventEmitter } from './emitter.js'

export type ThemeSource = 'system' | 'light' | 'dark'

export interface ElectronNativeTheme extends EventEmitter {
  themeSource: ThemeSource
  readonly shouldUseDarkColors: boolean
  readonly shouldUseDarkColorsForSystemIntegratedUI: boolean
  readonly shouldUseHighContrastColors: boolean
  readonly shouldUseInvertedColorScheme: boolean
  readonly inForcedColorsMode: boolean
  readonly prefersReducedTransparency: boolean
  /** `false`: the setting is one of macOS, and no media query tells it. */
  /** macOS only. */
  readonly shouldDifferentiateWithoutColor: undefined
}

interface MediaQuery {
  readonly matches: boolean
  readonly addEventListener?: (type: string, listener: () => void) => void
}

/** The realm, as much of it as is read: a window's `matchMedia`. */
export interface ThemeRealm {
  readonly matchMedia?: (query: string) => MediaQuery
}

const SOURCES: readonly unknown[] = ['system', 'light', 'dark']

export function createNativeTheme (realm: ThemeRealm): ElectronNativeTheme {
  const query = (text: string): MediaQuery | undefined => {
    try {
      return typeof realm.matchMedia === 'function' ? realm.matchMedia(text) : undefined
    } catch {
      return undefined
    }
  }
  const media = {
    dark: query('(prefers-color-scheme: dark)'),
    contrast: query('(prefers-contrast: more)'),
    inverted: query('(inverted-colors: inverted)'),
    forced: query('(forced-colors: active)'),
    transparency: query('(prefers-reduced-transparency: reduce)')
  }
  // After the queries above, which go on answering the person's own setting.
  const colorScheme = createColorScheme(realm as SchemeRealm)
  let source: ThemeSource = 'system'
  const dark = (): boolean => source === 'system' ? media.dark?.matches === true : source === 'dark'
  /** Every answer, as one value to compare. */
  const answers = (): string => [dark(), media.contrast?.matches, media.inverted?.matches, media.forced?.matches, media.transparency?.matches].map((answer) => answer === true ? 1 : 0).join('')

  class NativeTheme extends EventEmitter implements ElectronNativeTheme {
    get themeSource (): ThemeSource { return source }
    set themeSource (value: ThemeSource) {
      if (!SOURCES.includes(value)) throw new TypeError("themeSource must be one of 'system', 'light' or 'dark'")
      source = value
      colorScheme(value === 'system' ? undefined : value)
      changed()
    }

    get shouldUseDarkColors (): boolean { return dark() }
    get shouldUseDarkColorsForSystemIntegratedUI (): boolean { return dark() }
    get shouldUseHighContrastColors (): boolean { return media.contrast?.matches === true }
    get shouldUseInvertedColorScheme (): boolean { return media.inverted?.matches === true }
    get inForcedColorsMode (): boolean { return media.forced?.matches === true }
    get prefersReducedTransparency (): boolean { return media.transparency?.matches === true }
    get shouldDifferentiateWithoutColor (): undefined { return undefined }
  }

  const theme = new NativeTheme()
  let last = answers()
  const changed = (): void => {
    const now = answers()
    if (now === last) return
    last = now
    theme.emit('updated')
  }
  for (const each of Object.values(media)) each?.addEventListener?.('change', changed)
  return theme
}
