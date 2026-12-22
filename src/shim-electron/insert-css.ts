// `insertCSS` of `webContents` and `webFrame`. The style is a constructed sheet in the document's
// `adoptedStyleSheets`, which a page's own `<meta>` policy does not judge, where it drops a `<style>` element without
// a word. A constructed sheet ignores `@import`, so CSS with one, and a document with no constructed sheets, takes a
// `<style>` element.

import type { RealmGlobal } from './seams.js'

interface SheetRealm {
  readonly CSSStyleSheet?: new () => { replaceSync: (css: string) => void }
}

interface Adopting { adoptedStyleSheets?: unknown[] }

/** On a page with no document here: adds a style to it, and answers what takes it off (`isolated-page.ts`). */
export const PAGE_STYLE = Symbol('orivon.electron.pageStyle')

/** Adds `css` to the document of `page`, and answers what takes it off again. `undefined` where it has no document. */
export function addStyle (page: RealmGlobal | undefined, css: string): (() => void) | undefined {
  const own = (page as { [PAGE_STYLE]?: (css: string) => () => void } | undefined)?.[PAGE_STYLE]
  if (own !== undefined) return own(css)
  const document = page?.document
  if (document === undefined) return undefined
  const Sheet = (page as unknown as SheetRealm).CSSStyleSheet
  const adopting = document as unknown as Adopting
  if (Sheet !== undefined && Array.isArray(adopting.adoptedStyleSheets) && !/@import/i.test(css)) {
    const sheet = new Sheet()
    sheet.replaceSync(css)
    adopting.adoptedStyleSheets = [...adopting.adoptedStyleSheets, sheet]
    return () => { adopting.adoptedStyleSheets = (adopting.adoptedStyleSheets ?? []).filter((each) => each !== sheet) }
  }
  const style = document.createElement('style')
  style.textContent = css
  ;(document.head ?? document.documentElement).appendChild(style)
  return () => { style.remove() }
}
