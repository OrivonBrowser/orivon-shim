// `webContents.findInPage` and `stopFindInPage`, over the page's own text: the matches are drawn with the CSS custom
// highlight API, and `found-in-page` answers the count and the one that is active. A request asking for a new session
// (`findNext: true`, or other text) starts at the active match; one that does not goes to the next, or with
// `forward: false` the one before, as the facts case `exports-page.cjs` records. Text of form fields is not searched.

export interface FindResult {
  requestId: number
  matches: number
  activeMatchOrdinal: number
  selectionArea: { x: number, y: number, width: number, height: number }
  finalUpdate: boolean
}

export interface FindOptions { forward?: unknown, findNext?: unknown, matchCase?: unknown }

export interface Finder {
  find (text: string, options?: FindOptions): number
  stop (action?: string): void
}

/** What of a page's realm is used. */
export interface FindRealm {
  readonly document?: Document | undefined
  readonly getComputedStyle?: ((element: Element) => { display: string, visibility: string }) | undefined
  readonly CSS?: { highlights?: { set: (name: string, highlight: unknown) => void, delete: (name: string) => void } } | undefined
  readonly Highlight?: (new (...ranges: Range[]) => unknown) | undefined
  readonly CSSStyleSheet?: typeof CSSStyleSheet | undefined
  readonly getSelection?: (() => Selection | null) | undefined
}

const ALL = 'orivon-find'
const ACTIVE = 'orivon-find-active'
const SKIPPED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'IFRAME'])

interface Piece { node: Text, start: number }

/** The page's visible text as one string, with a line break between blocks, and where each node's text is in it. */
function textOf (realm: FindRealm): { text: string, pieces: Piece[] } {
  const pieces: Piece[] = []
  let text = ''
  const visit = (element: Node): void => {
    for (let child = element.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === 3) {
        pieces.push({ node: child as Text, start: text.length })
        text += (child as Text).data.replace(/[\n\t\r]/g, ' ')
        continue
      }
      if (child.nodeType !== 1) continue
      const of = child as Element
      if (SKIPPED.has(of.tagName)) continue
      if (of.tagName === 'BR') { text += '\n'; continue }
      const style = realm.getComputedStyle?.(of)
      if (style?.display === 'none' || style?.visibility === 'hidden') continue
      const block = style !== undefined && style.display !== '' && !style.display.startsWith('inline') && style.display !== 'contents'
      if (block && !text.endsWith('\n')) text += '\n'
      visit(of)
      if (block && !text.endsWith('\n')) text += '\n'
    }
  }
  const body = realm.document?.body
  if (body !== undefined && body !== null) visit(body)
  return { text, pieces }
}

function rangeAt (realm: FindRealm, pieces: Piece[], from: number, to: number): Range | undefined {
  const at = (offset: number, end: boolean): [Text, number] | undefined => {
    for (let index = pieces.length - 1; index >= 0; index--) {
      const piece = pieces[index] as Piece
      if (piece.start < offset || (!end && piece.start === offset)) return [piece.node, Math.min(offset - piece.start, piece.node.length)]
    }
    return undefined
  }
  const start = at(from, false)
  const end = at(to, true)
  if (start === undefined || end === undefined) return undefined
  const range = (realm.document as Document).createRange()
  range.setStart(...start)
  range.setEnd(...end)
  return range
}

export function createFinder (realm: () => FindRealm | undefined, task: (run: () => void) => void, found: (result: FindResult) => void): Finder {
  let requests = 0
  let session: { text: string, matchCase: boolean, ranges: Range[], active: number } | undefined
  let styled = new WeakSet<Document>()

  const style = (page: FindRealm): void => {
    const document = page.document
    if (document === undefined || page.CSSStyleSheet === undefined || styled.has(document)) return
    styled.add(document)
    const sheet = new page.CSSStyleSheet()
    sheet.replaceSync(`::highlight(${ALL}) { background: #ff0; color: #000; } ::highlight(${ACTIVE}) { background: #ff9632; color: #000; }`)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  }

  const draw = (page: FindRealm): void => {
    const highlights = page.CSS?.highlights
    if (highlights === undefined || page.Highlight === undefined) return
    highlights.delete(ALL)
    highlights.delete(ACTIVE)
    const active = session?.ranges[session.active]
    if (session === undefined || active === undefined) return
    style(page)
    highlights.set(ALL, new page.Highlight(...session.ranges.filter((range) => range !== active)))
    highlights.set(ACTIVE, new page.Highlight(active))
  }

  const search = (page: FindRealm, text: string, matchCase: boolean): Range[] => {
    const whole = textOf(page)
    const hay = matchCase ? whole.text : whole.text.toLowerCase()
    const needle = matchCase ? text : text.toLowerCase()
    const ranges: Range[] = []
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
      const range = rangeAt(page, whole.pieces, at, at + needle.length)
      if (range !== undefined) ranges.push(range)
    }
    return ranges
  }

  return {
    find (text, options = {}) {
      const id = ++requests
      const page = realm()
      if (page?.document === undefined) return id
      const matchCase = options.matchCase === true
      const step = options.forward === false ? -1 : 1
      const follows = options.findNext !== true && session !== undefined && session.text === text && session.matchCase === matchCase
      const before = session?.ranges[session.active]
      const last = session?.active ?? -1
      const ranges = search(page, text, matchCase)
      let active = 0
      if (ranges.length > 0 && follows) {
        active = (last + step + ranges.length) % ranges.length
      } else if (ranges.length > 0 && before !== undefined) {
        // `compareBoundaryPoints(START_TO_START)`: the first match that does not start before the active one.
        const at = ranges.findIndex((range) => range.compareBoundaryPoints(0, before) >= 0)
        active = at === -1 ? 0 : at
      }
      session = { text, matchCase, ranges, active }
      draw(page)
      const range = ranges[active]
      const holder = range?.startContainer.parentElement
      holder?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      const rect = range?.getBoundingClientRect?.()
      const result: FindResult = {
        requestId: id,
        matches: ranges.length,
        activeMatchOrdinal: ranges.length === 0 ? 0 : active + 1,
        selectionArea: { x: Math.round(rect?.x ?? 0), y: Math.round(rect?.y ?? 0), width: Math.round(rect?.width ?? 0), height: Math.round(rect?.height ?? 0) },
        finalUpdate: true
      }
      task(() => { found(result) })
      return id
    },

    stop (action = 'clearSelection') {
      const page = realm()
      const active = session?.ranges[session.active]
      session = undefined
      if (page === undefined) return
      draw(page)
      if (active === undefined || action === 'clearSelection') return
      const selection = page.getSelection?.()
      selection?.removeAllRanges()
      selection?.addRange(active)
      if (action === 'activateSelection') (active.startContainer.parentElement as HTMLElement | null)?.click?.()
    }
  }
}
