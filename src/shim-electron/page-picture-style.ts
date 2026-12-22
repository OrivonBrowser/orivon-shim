// The styles of a document as one text, for the copy of the page `page-picture.ts` draws. The copy is laid out by the
// browser from the page's own rules, so it breaks its lines and sizes its boxes as the page does. What an image cannot
// know is settled here: a media query is asked of the page, a state such as `:hover` becomes an attribute the copy
// carries, and an address becomes the bytes behind it.

/** What the elements of the copy carry in place of a state or of being the document's root. */
export const STATE_ATTRIBUTE = 'data-orivon-state'
/** The one element the copy adds, which places a scroll. */
export const MARK_ATTRIBUTE = 'data-orivon-mark'

const STATE = /(?<![\\:]):(hover|focus-visible|focus-within|focus|active|target|indeterminate|fullscreen|popover-open|modal|user-invalid|user-valid|autofill|-webkit-autofill|defined|root|link|any-link|-webkit-any-link)(?![\w-])/g
// The specificity of `:last-child`, without the element that places a scroll.
const LAST = /(?<![\\:]):last-child(?![\w-])/g
const LAST_OF_PAGE = `:nth-last-child(1 of :where(:not([${MARK_ATTRIBUTE}])))`

export interface StyleSource {
  readonly view: Window & typeof globalThis
  /** Whether a media query holds for the picture. */
  readonly media: (query: string) => boolean
  /** Names an address in the text: the bytes behind it are put there once they are read. */
  readonly link: (address: string) => string
  /** The rules of a sheet of another site, read apart: the page may use such a sheet and not list it. */
  readonly foreign?: ((sheet: CSSStyleSheet) => CSSRuleList | undefined) | undefined
  /** The window the copy is measured by where that is not the size it is drawn at: a printed page's. */
  readonly page?: { readonly width: number, readonly height: number } | undefined
}

export interface StyleText {
  readonly css: string
  /** The states the rules ask about. */
  readonly states: ReadonlySet<string>
}

export const absolute = (value: string, base: string): string | undefined => {
  try { return new URL(value, base).href } catch { return undefined }
}

const BY_WINDOW = /(?<![\w.#-])(-?\d*\.?\d+(?:e[+-]?\d+)?)([sld]?v(?:w|h|min|max|i|b))\b/gi

/** The lengths of a style that are parts of the window, in pixels of `page`. */
const measuredBy = (text: string, page: { readonly width: number, readonly height: number }): string => text.replace(BY_WINDOW, (_whole, amount: string, unit: string) => {
  const side = /(w|h|min|max|i|b)$/i.exec(unit)?.[1]?.toLowerCase()
  const whole = side === 'w' || side === 'i' ? page.width : side === 'h' || side === 'b' ? page.height : side === 'min' ? Math.min(page.width, page.height) : Math.max(page.width, page.height)
  return `${String(Number(amount) * whole / 100)}px`
})

const dark = (source: StyleSource): boolean => source.media('(prefers-color-scheme: dark)')

/** Declarations with their addresses named by `link`, and with a colour scheme of both kinds settled as the page's is. */
export function declarations (text: string, base: string, source: StyleSource): string {
  let out = text
  if (out.includes('url(')) {
    out = out.replace(/url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s)]*))\s*\)/g, (whole, double?: string, single?: string, bare?: string) => {
      const value = (double ?? single ?? bare ?? '').replace(/\\(.)/g, '$1')
      if (value === '' || value.startsWith('#') || value.startsWith('data:')) return whole
      const address = absolute(value, base)
      return address === undefined ? whole : `url("${source.link(address)}")`
    })
  }
  if (source.page !== undefined) out = measuredBy(out, source.page)
  if (out.includes('color-scheme')) {
    out = out.replace(/color-scheme:\s*([^;}!]+)/g, (whole, value: string) => /\blight\b/.test(value) && /\bdark\b/.test(value) ? `color-scheme: ${dark(source) ? 'dark' : 'light'}` : whole)
  }
  return out
}

const unquoted = (name: string): string => name.trim().replace(/^["']|["']$/g, '').toLowerCase()

/** The first source of a font the browser reads, as `link` names it, after the fonts of the computer listed before it. */
function fontFace (rule: CSSFontFaceRule, base: string, source: StyleSource): string {
  const { style } = rule
  const family = unquoted(style.getPropertyValue('font-family'))
  const range = style.getPropertyValue('unicode-range').replace(/\s+/g, '').toUpperCase()
  const loaded = Array.from(source.view.document.fonts as unknown as Iterable<FontFace>).some((face) => face.status === 'loaded' && unquoted(face.family) === family &&
    (range === '' || face.unicodeRange.replace(/\s+/g, '').toUpperCase() === range))
  if (!loaded) return ''
  const kept: string[] = []
  for (const part of style.getPropertyValue('src').split(/,(?=\s*(?:url|local)\()/)) {
    if (/^\s*local\(/.test(part)) { kept.push(part); continue }
    const format = /format\(\s*["']?([\w-]+)/.exec(part)?.[1]
    if (format !== undefined && !/^(woff2?|truetype|opentype|collection)/.test(format)) continue
    kept.push(declarations(part, base, source))
    break
  }
  const rest = Array.from(style).filter((name) => name !== 'src').map((name) => `${name}: ${style.getPropertyValue(name)};`).join(' ')
  return `@font-face { ${rest} src: ${kept.join(', ')}; }\n`
}

/** The text of the page's rules, in the order they apply. */
export function styleText (source: StyleSource): StyleText {
  const states = new Set<string>()
  const { document } = source.view

  const selector = (text: string): string => text
    .replace(STATE, (_whole, name: string) => {
      states.add(name)
      return name === 'defined' ? `:not([${STATE_ATTRIBUTE}~="undefined"])` : `[${STATE_ATTRIBUTE}~="${name}"]`
    })
    .replace(LAST, LAST_OF_PAGE)

  /** Whether a rule that names an address draws anything: a picture nothing shows is not read. */
  const used = (text: string): boolean => {
    try { return document.querySelector(text.replace(/::?(?:before|after|first-line|first-letter|marker|placeholder|selection|backdrop|-webkit-[\w-]+)(?:\([^)]*\))?/g, '').replace(/(^|,)\s*(?=,|$)/g, '$1*')) !== null } catch { return true }
  }

  const styled = (rule: CSSStyleRule, base: string): string => {
    const own = rule.style.cssText
    const nested = rule.cssRules?.length > 0 ? list(rule.cssRules, base) : ''
    if (own === '' && nested === '') return ''
    const text = own.includes('url(') && !rule.selectorText.includes('&') && !used(rule.selectorText) ? own.replace(/url\([^)]*\)/g, 'none') : own
    return `${selector(rule.selectorText)} { ${declarations(text, base, source)} ${nested}}\n`
  }

  const one = (rule: CSSRule, base: string): string => {
    switch (rule.constructor.name) {
      case 'CSSStyleRule': return styled(rule as CSSStyleRule, base)
      case 'CSSNestedDeclarations': return declarations((rule as CSSStyleRule).style.cssText, base, source)
      case 'CSSMediaRule': return source.media((rule as CSSMediaRule).media.mediaText) ? list((rule as CSSMediaRule).cssRules, base) : ''
      case 'CSSFontFaceRule': return fontFace(rule as CSSFontFaceRule, base, source)
      case 'CSSImportRule': {
        const { media, styleSheet } = rule as CSSImportRule
        if (styleSheet === null || !source.media(media.mediaText)) return ''
        const text = sheet(styleSheet)
        const { layerName, supportsText } = rule as CSSImportRule & { readonly layerName?: string | null, readonly supportsText?: string | null }
        const layered = layerName === null || layerName === undefined ? text : `@layer ${layerName} { ${text} }\n`
        return supportsText === null || supportsText === undefined ? layered : `@supports (${supportsText}) { ${layered} }\n`
      }
      // An animation is drawn where the page has it, and a page rule or a transition draws nothing here.
      case 'CSSKeyframesRule': case 'CSSPageRule': case 'CSSStartingStyleRule': case 'CSSViewTransitionRule': case 'CSSNamespaceRule': case 'CSSCharsetRule': return ''
      default: {
        const inner = (rule as CSSGroupingRule).cssRules
        if (inner === undefined) return `${declarations(rule.cssText, base, source)}\n`
        return `${selector(rule.cssText.slice(0, rule.cssText.indexOf('{')))} { ${list(inner, base)} }\n`
      }
    }
  }
  const list = (rules: CSSRuleList, base: string): string => {
    let text = ''
    for (const rule of Array.from(rules)) text += one(rule, base)
    return text
  }
  const sheet = (given: CSSStyleSheet): string => {
    if (given.disabled || !source.media(given.media?.mediaText ?? '')) return ''
    let rules: CSSRuleList | undefined
    try { rules = given.cssRules } catch { rules = source.foreign?.(given) }
    return rules === undefined ? '' : list(rules, given.href ?? document.baseURI)
  }
  const css = [...Array.from(document.styleSheets), ...(document.adoptedStyleSheets ?? [])].map(sheet).join('')
  // An image has no links: what the browser gives them stands under every rule of the page.
  states.add('any-link')
  return { css: `@layer orivon-links { [${STATE_ATTRIBUTE}~="any-link"] { color: -webkit-link; text-decoration: underline; cursor: pointer } }\n${css}`, states }
}
