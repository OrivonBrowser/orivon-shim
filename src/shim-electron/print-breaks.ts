// Where a document laid out in one long column is cut into pages, and what stands on each: the lines and rows no cut
// goes through, the breaks the page's styles ask for, the words with their places, the links and the headings. All is
// read off a laid out copy of the page (`print-pdf.ts`), in its own CSS pixels.

/** A stretch of the column, from its top. */
export interface Stretch { readonly top: number, readonly bottom: number }

export interface Cut extends Stretch {
  /** The head of the table this page starts inside, drawn again at its top. */
  readonly head: Stretch | undefined
}

export interface Column {
  readonly total: number
  /** What a page is not to end inside. */
  readonly whole: readonly Stretch[]
  /** Where a page must end. */
  readonly forced: readonly number[]
  readonly tables: ReadonlyArray<{ readonly head: Stretch, readonly bottom: number }>
  /** The space between blocks: what a page would begin with of it is left out. */
  readonly gaps: readonly Stretch[]
}

/** `fixed`: on every page, at its place of the page and not of the column. */
export interface Word { readonly fixed: boolean, readonly text: string, readonly left: number, readonly top: number, readonly width: number, readonly height: number, readonly size: number }
export interface Link { readonly fixed: boolean, readonly href: string, readonly left: number, readonly top: number, readonly width: number, readonly height: number }
export interface Heading { readonly title: string, readonly level: number, readonly top: number }

export interface Measured extends Column {
  /** The widest the document goes. */
  readonly across: number
  readonly words: readonly Word[]
  readonly links: readonly Link[]
  readonly headings: readonly Heading[]
  /** The outermost elements that stand on every page (`position: fixed`). */
  readonly fixed: readonly Element[]
  /** The elements a link inside the document leads to. */
  readonly targets: ReadonlyMap<string, number>
}

/** What two positions of the same line may differ by. */
const CLOSE = 0.5

/** The pages of a column, each `height` long at most. */
export function cutPages (column: Column, height: number): Cut[] {
  const whole = column.whole.filter(({ top, bottom }) => bottom - top <= height + CLOSE && bottom > top).sort((a, b) => b.top - a.top)
  const forced = [...new Set(column.forced)].sort((a, b) => a - b)
  const gaps = [...column.gaps].sort((a, b) => a.top - b.top)
  const cuts: Cut[] = []
  let top = 0
  while (cuts.length < 10_000) {
    const table = column.tables.find(({ head, bottom }) => head.bottom <= top + CLOSE && bottom > top + CLOSE && head.bottom - head.top <= height / 4)
    const room = height - (table === undefined ? 0 : table.head.bottom - table.head.top)
    const must = forced.find((at) => at > top + CLOSE && at <= top + room + CLOSE)
    let bottom = must ?? Math.min(column.total, top + room)
    if (must === undefined && bottom < column.total - CLOSE) {
      // Later ones first: moving above one may bring the cut into another that starts before it.
      for (const part of whole) if (part.top < bottom - CLOSE && part.bottom > bottom + CLOSE && part.top > top + CLOSE) bottom = part.top
    }
    cuts.push({ top, bottom, head: table?.head })
    if (bottom >= column.total - CLOSE) break
    top = bottom
    if (must !== undefined) continue
    for (const gap of gaps) {
      if (gap.top > top + CLOSE) break
      if (gap.bottom > top && !column.whole.some((part) => part.top < gap.bottom - CLOSE && part.bottom > top + CLOSE)) top = gap.bottom
    }
    if (top >= column.total - CLOSE) break
  }
  return cuts
}

const isInline = (display: string): boolean => display.startsWith('inline') || display === 'contents' || display.startsWith('ruby')
const breaks = (value: string): boolean => /^(always|page|left|right|recto|verso|all)$/.test(value)
const pixels = (value: string): number => { const read = parseFloat(value); return Number.isFinite(read) ? read : 0 }

const transformed = (text: string, transform: string): string => transform === 'uppercase' ? text.toUpperCase() : transform === 'lowercase' ? text.toLowerCase() : transform === 'capitalize' ? text.replace(/^\P{L}*\p{L}/u, (first) => first.toUpperCase()) : text

/** Reads the column off the document `root` is the page of. */
export function measure (view: Window & typeof globalThis, root: Element): Measured {
  const { document } = view
  const origin = root.getBoundingClientRect()
  const whole: Stretch[] = []
  const forced: number[] = []
  const tables: Array<{ head: Stretch, bottom: number }> = []
  const words: Word[] = []
  const links: Link[] = []
  const headings: Heading[] = []
  const gaps: Stretch[] = []
  const fixed: Element[] = []
  const targets = new Map<string, number>()
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (element: Element): CSSStyleDeclaration => {
    let style = styles.get(element)
    if (style === undefined) styles.set(element, style = view.getComputedStyle(element))
    return style
  }
  const down = (box: DOMRect): Stretch => ({ top: box.top - origin.top, bottom: box.bottom - origin.top })
  const stays = new Map<Element, boolean>()
  /** Whether an element is on every page: it, or one it is in, is fixed to the page. */
  const isFixed = (element: Element): boolean => {
    let known = stays.get(element)
    if (known === undefined) {
      const above = element !== root && element.parentElement !== null && isFixed(element.parentElement)
      known = above || styleOf(element).position === 'fixed'
      if (known && !above) fixed.push(element)
      stays.set(element, known)
    }
    return known
  }
  type Sides = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>
  const clips = new Map<Element, Sides | undefined>()
  /** What the boxes that hide what leaves them let show of what is in `element`. */
  const clipOf = (element: Element): Sides | undefined => {
    if (element === root || element.localName === 'body') return undefined
    if (clips.has(element)) return clips.get(element)
    let clip = element.parentElement === null ? undefined : clipOf(element.parentElement)
    if (!/^(inline|contents)$/.test(styleOf(element).display) && !/^visible/.test(styleOf(element).overflow)) {
      const { left, top, right, bottom } = element.getBoundingClientRect()
      clip = clip === undefined ? { left, top, right, bottom } : { left: Math.max(left, clip.left), top: Math.max(top, clip.top), right: Math.min(right, clip.right), bottom: Math.min(bottom, clip.bottom) }
    }
    clips.set(element, clip)
    return clip
  }
  const shows = (element: Element, box: DOMRect): boolean => {
    const clip = clipOf(element)
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    return clip === undefined || (x > clip.left && x < clip.right && y > clip.top && y < clip.bottom)
  }
  let across = 0
  let total = 0

  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const style = styleOf(element)
    if (style.display === 'none') continue
    const box = element.getBoundingClientRect()
    if (element.id !== '') targets.set(element.id, box.top - origin.top)
    if (box.width === 0 && box.height === 0) continue
    const at = down(box)
    const name = element.localName
    const every = isFixed(element)
    if (!every && style.visibility !== 'hidden') {
      // What a clipping box hides does not widen the page.
      if (element.parentElement === null || !/hidden|auto|scroll|clip/.test(styleOf(element.parentElement).overflow)) across = Math.max(across, box.right - origin.left)
      total = Math.max(total, at.bottom + (name === 'body' ? pixels(style.marginBottom) : 0))
    }
    const next = element.nextElementSibling
    if (!every) flow(element, style, at, next)
    if (name === 'a' && element.hasAttribute('href')) {
      for (const part of Array.from(element.getClientRects())) if (part.width > 0 && shows(element, part)) links.push({ fixed: every, href: element.getAttribute('href') ?? '', left: part.left - origin.left, top: part.top - origin.top, width: part.width, height: part.height })
    }
    if ((name === 'input' && !/^(checkbox|radio|range|color|hidden|file|image)$/.test((element as HTMLInputElement).type)) || name === 'select') {
      const value = name === 'select' ? (element as HTMLSelectElement).selectedOptions[0]?.text ?? '' : (element as HTMLInputElement).value
      const text = (element as HTMLInputElement).type === 'password' ? '\u2022'.repeat(value.length) : value
      const size = pixels(style.fontSize)
      if (text !== '' && shows(element, box)) words.push({ fixed: every, text, left: box.left - origin.left + pixels(style.paddingLeft) + pixels(style.borderLeftWidth), top: at.top + (box.height - size * 1.2) / 2, width: Math.min(box.width, text.length * size * 0.5), height: size * 1.2, size })
    }
  }

  /** What an element of the column says of the breaks. */
  function flow (element: Element, style: CSSStyleDeclaration, at: Stretch, next: Element | null): void {
    const name = element.localName
    const above = element.previousElementSibling
    const start = at.top - Math.max(0, pixels(style.marginTop))
    const block = !isInline(style.display) && !/^(absolute|fixed)$/.test(style.position)
    if (breaks(style.breakBefore)) forced.push(above === null ? start : Math.max(start, Math.min(at.top, down(above.getBoundingClientRect()).bottom)))
    if (breaks(style.breakAfter)) forced.push(at.bottom + (next === null ? 0 : Math.min(pixels(style.marginBottom), Math.max(0, down(next.getBoundingClientRect()).top - at.bottom))))
    if (block && start < at.top) gaps.push({ top: start, bottom: at.top })
    if (block && pixels(style.marginBottom) > 0) gaps.push({ top: at.bottom, bottom: at.bottom + pixels(style.marginBottom) })
    if (/^avoid/.test(style.breakInside) || /^(img|svg|canvas|video|input|button|select|textarea|meter|progress|hr|tr|math)$/.test(name) || style.display === 'inline-block' || style.display === 'inline-flex') whole.push(at)
    if (next !== null && (/^avoid/.test(style.breakAfter) || /^avoid/.test(styleOf(next).breakBefore))) whole.push({ top: at.top, bottom: Math.min(down(next.getBoundingClientRect()).bottom, down(next.getBoundingClientRect()).top + 2 * pixels(styleOf(next).fontSize) * 1.3) })
    if (name === 'table') {
      const head = Array.from(element.children).find((child) => styleOf(child).display === 'table-header-group')
      if (head !== undefined) tables.push({ head: down(head.getBoundingClientRect()), bottom: at.bottom })
    }
    if (/^h[1-6]$/.test(name)) headings.push({ title: (element.textContent ?? '').replace(/\s+/g, ' ').trim(), level: Number(name.slice(1)), top: at.top })
  }

  // The lines of each block, from the boxes of its words.
  const lines = new Map<Element, Array<{ top: number, bottom: number }>>()
  const range = document.createRange()
  const walker = document.createTreeWalker(root, 4 /* text */)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement
    const text = node.nodeValue ?? ''
    if (parent === null || !/\S/.test(text) || parent.localName === 'option') continue
    const style = styleOf(parent)
    let block = parent
    while (isInline(styleOf(block).display) && block !== root && block.parentElement !== null) block = block.parentElement
    let own = lines.get(block)
    if (own === undefined) lines.set(block, own = [])
    const tall = pixels(styleOf(block).lineHeight)
    const size = pixels(style.fontSize)
    const hidden = style.visibility === 'hidden'
    const every = isFixed(parent)
    const add = (from: number, to: number, box: DOMRect): void => {
      if (box.width === 0 || !shows(parent, box)) return
      const word = { fixed: every, text: transformed(text.slice(from, to), style.textTransform), left: box.left - origin.left, top: box.top - origin.top, width: box.width, height: box.height, size }
      if (every) { if (!hidden) words.push(word); return }
      const { top, bottom } = down(box)
      const more = Math.max(0, tall - (bottom - top)) / 2
      const line = (own as Array<{ top: number, bottom: number }>).at(-1)
      if (line !== undefined && top < line.bottom - more - CLOSE && bottom > line.top + more + CLOSE) { line.top = Math.min(line.top, top - more); line.bottom = Math.max(line.bottom, bottom + more) } else own?.push({ top: top - more, bottom: bottom + more })
      if (!hidden) words.push(word)
    }
    for (const match of text.matchAll(/\S+/g)) {
      const from = match.index
      const to = from + match[0].length
      range.setStart(node, from)
      range.setEnd(node, to)
      const boxes = range.getClientRects()
      if (boxes.length === 1) { add(from, to, boxes[0] as DOMRect); continue }
      // A word broken over two lines: each part is a word of its line.
      let start = from
      let last: DOMRect | undefined
      let box: DOMRect | undefined
      for (let at = from; at < to; at++) {
        range.setStart(node, at)
        range.setEnd(node, at + 1)
        const one = range.getBoundingClientRect()
        if (one.width === 0) continue
        if (last !== undefined && box !== undefined && Math.abs(one.top - last.top) > size / 2) { add(start, at, box); start = at; box = undefined }
        box = box === undefined ? one : new view.DOMRect(Math.min(box.left, one.left), Math.min(box.top, one.top), Math.max(box.right, one.right) - Math.min(box.left, one.left), Math.max(box.bottom, one.bottom) - Math.min(box.top, one.top))
        last = one
      }
      if (box !== undefined) add(start, to, box)
    }
  }
  for (const [block, own] of lines) {
    own.sort((a, b) => a.top - b.top)
    const [first] = own
    if (first === undefined) continue
    whole.push(...own)
    // A block's first line does not leave its top edge behind, nor that of a box it opens.
    let edge = first.top
    for (let at: Element | null = block; at !== null && at !== root && at.localName !== 'body'; at = at.parentElement) {
      edge = Math.min(edge, down(at.getBoundingClientRect()).top)
      if (at.previousElementSibling !== null || at.parentElement?.localName === 'body') break
    }
    whole.push({ top: edge, bottom: first.bottom })
    const style = styleOf(block)
    const count = (value: string): number => Math.max(1, Math.trunc(pixels(value)) || 2)
    whole.push({ top: edge, bottom: (own[Math.min(own.length, count(style.orphans)) - 1] ?? first).bottom })
    whole.push({ top: (own[Math.max(0, own.length - count(style.widows))] ?? first).top, bottom: (own.at(-1) ?? first).bottom })
  }
  return { total, across, whole, forced, tables, gaps, fixed, words, links, headings, targets }
}
