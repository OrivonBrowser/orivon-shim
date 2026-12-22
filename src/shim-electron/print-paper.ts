// Paper, as a page's styles see it: the sheets by name, what `@page` asks for, how media queries are answered for print, and
// the copy of the page laid out for it. It runs where the page is, as `page-copy.ts` does.

import { copyOfPage, type CopyDeps } from './page-copy.js'
import type { CopyOptions, PageCopy, PageView } from './page-picture-copy.js'

export const PAPERS: Readonly<Record<string, readonly [number, number]>> = {
  letter: [8.5, 11], legal: [8.5, 14], tabloid: [11, 17], ledger: [17, 11], a0: [33.1, 46.8], a1: [23.4, 33.1], a2: [16.54, 23.4], a3: [11.7, 16.54], a4: [8.27, 11.7], a5: [5.83, 8.27], a6: [4.13, 5.83]
}

/** The sheets as `@page` names them, in millimetres: the sizes above are rounded. */
const SHEETS: Readonly<Record<string, readonly [number, number]>> = { a0: [841, 1189], a1: [594, 841], a2: [420, 594], a3: [297, 420], a4: [210, 297], a5: [148, 210], a6: [105, 148] }

export interface Sides { readonly top: number, readonly right: number, readonly bottom: number, readonly left: number }

const UNITS: Readonly<Record<string, number>> = { in: 1, cm: 1 / 2.54, mm: 1 / 25.4, q: 1 / 101.6, pt: 1 / 72, pc: 1 / 6, px: 1 / 96 }
const inches = (value: string): number | undefined => {
  const [, amount, unit] = /^(-?[\d.]+)(in|cm|mm|q|pt|pc|px)$/i.exec(value.trim()) ?? []
  return amount === undefined || unit === undefined ? undefined : Number(amount) * (UNITS[unit.toLowerCase()] ?? 0)
}

/** A media query as paper of the size of `frame` answers it. */
export function onPaper (query: string, frame: { matchMedia: (query: string) => { readonly matches: boolean } }): boolean {
  if (query.trim() === '') return true
  return query.split(',').some((part) => {
    const text = part.trim().replace(/\(\s*prefers-color-scheme\s*:\s*(\w+)\s*\)/gi, (_whole, scheme: string) => scheme.toLowerCase() === 'dark' ? '(max-width: -1px)' : '(min-width: 0px)')
    const [, not, type] = /^(not\s+|only\s+)?(screen|speech|tty|tv|projection|handheld)\b/i.exec(text) ?? []
    if (type !== undefined) return /^not/i.test(not ?? '')
    return frame.matchMedia(text.replace(/^((?:not\s+|only\s+)?)print\b/i, '$1all')).matches
  })
}

/** What the page's `@page` rules say of every page, in inches. */
export interface PageRule {
  readonly size?: readonly [number, number] | 'landscape' | 'portrait' | undefined
  readonly margins: Partial<Record<keyof Sides, number>>
}

export function pageRule (view: PageView): PageRule {
  const media = (query: string): boolean => onPaper(query, { matchMedia: () => ({ matches: true }) })
  const found: { size?: PageRule['size'], margins: PageRule['margins'] } = { margins: {} }
  const look = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule.constructor.name === 'CSSMediaRule') { if (media((rule as CSSMediaRule).media.mediaText)) look((rule as CSSMediaRule).cssRules); continue }
      if (rule.constructor.name !== 'CSSPageRule') { const inner = (rule as CSSGroupingRule).cssRules; if (inner !== undefined && rule.constructor.name !== 'CSSStyleRule') look(inner); continue }
      const { selectorText, style } = rule as CSSPageRule
      if (selectorText !== '') continue
      for (const side of ['top', 'right', 'bottom', 'left'] as const) { const value = inches(style.getPropertyValue(`margin-${side}`).replace(/^0$/, '0px')); if (value !== undefined) found.margins[side] = value }
      const size = style.getPropertyValue('size').trim()
      if (size === '') continue
      const lengths = size.split(/\s+/).map(inches).filter((value) => value !== undefined)
      const name = (/\b(a[0-6]|letter|legal|ledger|tabloid)\b/i.exec(size)?.[1] ?? '').toLowerCase()
      const named = SHEETS[name]?.map((side) => side / 25.4) ?? PAPERS[name]
      const turned = /\blandscape\b/i.test(size)
      if (lengths.length > 0) found.size = [lengths[0] as number, lengths[1] ?? lengths[0] as number]
      else if (named !== undefined) found.size = turned ? [Math.max(...named), Math.min(...named)] : [Math.min(...named), Math.max(...named)]
      else if (turned || /\bportrait\b/i.test(size)) found.size = turned ? 'landscape' : 'portrait'
    }
  }
  for (const sheet of [...Array.from(view.document.styleSheets), ...(view.document.adoptedStyleSheets ?? [])]) {
    try { if (!sheet.disabled && media(sheet.media.mediaText)) look(sheet.cssRules) } catch { /* another site's: it says nothing of the paper */ }
  }
  return found
}

/** The longest side of a page of a PDF. */
const MOST_INCHES = 200

/** The rule a page that is not the app's own says it has: what is no length of a sheet is left out. */
export function readRule (given: unknown): PageRule & { readonly base: string } {
  const { size, margins, base } = (typeof given === 'object' && given !== null ? given : {}) as Record<string, unknown>
  const length = (value: unknown, least: number): value is number => typeof value === 'number' && value >= least && value <= MOST_INCHES
  const sheet = Array.isArray(size) && length(size[0], 0.1) && length(size[1], 0.1) ? [size[0], size[1]] as const : undefined
  const sides = Object.entries(typeof margins === 'object' && margins !== null ? margins : {}).filter(([, value]) => length(value, 0))
  return {
    size: sheet ?? (size === 'landscape' || size === 'portrait' ? size : undefined),
    margins: Object.fromEntries(sides) as PageRule['margins'],
    base: typeof base === 'string' ? base : 'about:blank'
  }
}

/** The page's own area of the paper, in CSS pixels, and whether what lies behind its words is printed. */
export type Paper = NonNullable<CopyOptions['print']>

/** The copy of the page as `paper` shows it. */
export async function paperCopy (deps: CopyDeps, paper: Paper): Promise<PageCopy> {
  const asked = (feature: string): boolean => paperMatches(deps.view, feature, paper.width, paper.height)
  return await copyOfPage(deps, (query) => onPaper(query, { matchMedia: (text) => ({ matches: asked(text) }) }), paper)
}

/** A media query without a type, asked of paper `width` by `height`: the page's own window answers what is not of size. */
function paperMatches (view: PageView, query: string, width: number, height: number): boolean {
  const sized = query.replace(/\(\s*(min-|max-)?(width|height)\s*:\s*([^)]+)\)/gi, (whole, bound: string | undefined, side: string, value: string) => {
    const wanted = lengthOf(value)
    if (wanted === undefined) return whole
    const has = side.toLowerCase() === 'width' ? width : height
    return truth(bound === undefined ? Math.abs(has - wanted) < 0.5 : bound.toLowerCase() === 'min-' ? has >= wanted : has <= wanted)
  }).replace(/\(\s*(width|height)\s*(<=?|>=?|=)\s*([^)]+)\)/gi, (whole, side: string, sign: string, value: string) => {
    const wanted = lengthOf(value)
    if (wanted === undefined) return whole
    const has = side.toLowerCase() === 'width' ? width : height
    return truth(sign === '<' ? has < wanted : sign === '<=' ? has <= wanted : sign === '>' ? has > wanted : sign === '>=' ? has >= wanted : has === wanted)
  }).replace(/\(\s*orientation\s*:\s*(\w+)\s*\)/gi, (_whole, way: string) => truth((way.toLowerCase() === 'landscape') === width > height))
  return view.matchMedia(sized).matches
}
const truth = (value: boolean): string => value ? '(min-width: 0px)' : '(max-width: -1px)'
const lengthOf = (value: string): number | undefined => {
  const font = /^([\d.]+)r?em$/.exec(value.trim())?.[1]
  const read = font === undefined ? inches(value.trim().replace(/^0$/, '0px')) : Number(font) / 6
  return read === undefined ? undefined : read * 96
}
