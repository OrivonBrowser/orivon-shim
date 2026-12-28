// A copy of a document as the text of an SVG image, for `page-picture.ts` to draw. A page cannot photograph itself, but
// it can lay its own document out again: the copy holds the elements with their rules (`page-picture-style.ts`), what
// was typed and ticked in them, where they are scrolled to and how far their animations are, and the bytes of the
// pictures and fonts, since an image loads nothing. What has a picture of its own (a canvas, a video, a frame) is
// that picture, in the box the element has. A shadow tree has no place in an image: its elements are put where they
// are drawn, each with all of its computed style.

import { declarations, MARK_ATTRIBUTE, STATE_ATTRIBUTE, styleText, type StyleSource } from './page-picture-style.js'
import { inertText } from './trusted-text.js'

const XHTML = 'http://www.w3.org/1999/xhtml'
const PART_ATTRIBUTE = 'data-orivon-part'
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
/** The front of everything, where the browser draws a modal dialog and a popover. */
const TOP = '2147483647'

export type PageView = Window & typeof globalThis

export interface CopyOptions {
  readonly view: PageView
  readonly media: (query: string) => boolean
  /** The bytes behind an address as a `data:` address; `null` where they cannot be read. */
  readonly data: (address: string) => Promise<string | null>
  /** The text behind an address. */
  readonly text: (address: string) => Promise<string | null>
  readonly foreign?: StyleSource['foreign']
  readonly depth?: number
  /** For paper: the page's own area in CSS pixels, in which the document is laid out as one column that does not scroll. */
  readonly print?: { readonly width: number, readonly height: number, readonly backgrounds: boolean }
}

export interface PageCopy {
  /** The SVG document, once everything it draws is read. */
  readonly svg: Promise<string>
  readonly width: number
  readonly height: number
  /** The colour under a page that paints none: a dark page's is not white. */
  readonly base: string | undefined
}

const VOID_OF_CONTENT = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'title', 'base', 'track', 'param'])
/** The attributes that would load something, or run. */
const DROPPED = new Set(['src', 'srcset', 'sizes', 'loading', 'crossorigin', 'integrity', 'autofocus', 'autoplay', 'ping'])

/** Whether a box that scrolls shows no bar, as where the bars lie over the page or are off. */
function barless (element: HTMLElement, style: CSSStyleDeclaration): boolean {
  const down = /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight
  const across = /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth
  const taken = bars(element, style)
  return (down && taken.across < 1) || (across && taken.down < 1)
}

/** The room the bars of a box take from it. */
function bars (element: HTMLElement, style: CSSStyleDeclaration): { across: number, down: number } {
  if (element.clientWidth === 0) return { across: 0, down: 0 }
  return {
    across: element.offsetWidth - element.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth),
    down: element.offsetHeight - element.clientHeight - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth)
  }
}

const isElement = (node: Node): node is Element => node.nodeType === 1
/** An element the shim put in the page: a window or a view of its own, a notice. */
const ofTheShim = (element: Element): boolean => Array.from(element.attributes).some(({ name }) => name.startsWith('data-orivon-electron'))

/** What an XML document may hold: a control character or half of a pair ends its parsing. */
// eslint-disable-next-line no-control-regex
const xmlText = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')

const kebab = (name: string): string => name === 'cssFloat' ? 'float' : name === 'cssOffset' ? 'offset' : name.startsWith('--') ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

/** Every computed property, as declarations nothing in the page's rules overrides. */
function everything (style: CSSStyleDeclaration, source: StyleSource, base: string, element?: Element): string {
  let text = ''
  for (const name of Array.from(style)) {
    if (name.startsWith('animation') || name.startsWith('transition') || name.startsWith('view-transition')) continue
    text += `${name}:${style.getPropertyValue(name)}!important;`
  }
  // The computed size of a box with bars leaves them out.
  if (element !== undefined && style.boxSizing === 'content-box' && 'offsetWidth' in element) {
    const { across, down } = bars(element as HTMLElement, style)
    if (across >= 1) text += `width:${String(parseFloat(style.width) + across)}px!important;`
    if (down >= 1) text += `height:${String(parseFloat(style.height) + down)}px!important;`
  }
  return declarations(text, base, source)
}

/** The colour of words on paper that has no background: one too near white is darkened, as the browser does. */
export function forPaper (color: string): string | undefined {
  const [red = 0, green = 0, blue = 0, alpha = 1] = (/^rgba?\(([^)]*)\)/.exec(color)?.[1] ?? '').split(/[\s,/]+/).filter((part) => part !== '').map(Number)
  if (!color.startsWith('rgb') || (255 - red) ** 2 + (255 - green) ** 2 + (255 - blue) ** 2 > 65025) return undefined
  if (red === 255 && green === 255 && blue === 255) return `rgba(171, 171, 171, ${String(alpha)})`
  const most = Math.max(red, green, blue) / 255
  const factor = Math.max(0, (most - 0.33) / most)
  return `rgba(${[red, green, blue].map((part) => String(Math.round(part * factor))).join(', ')}, ${String(alpha)})`
}

/** What a canvas shows, or `null` where it holds another site's pixels. */
function canvasPicture (canvas: HTMLCanvasElement): string | null {
  try {
    const data = canvas.toDataURL('image/png')
    return data.startsWith('data:image/') ? data : null
  } catch {
    return null
  }
}

function drawnPicture (document: Document, drawn: CanvasImageSource, width: number, height: number): string | null {
  if (width <= 0 || height <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try { canvas.getContext('2d')?.drawImage(drawn, 0, 0, width, height) } catch { return null }
  return canvasPicture(canvas)
}

/** The properties each running or finished animation sets, by the element and the part of it they are set on. */
function animated (document: Document): Map<Element, Map<string, Set<string>>> {
  const found = new Map<Element, Map<string, Set<string>>>()
  for (const animation of document.getAnimations?.() ?? []) {
    const effect = animation.effect as KeyframeEffect | null
    const target = effect?.target
    if (effect === null || target === null || target === undefined || typeof effect.getKeyframes !== 'function') continue
    let parts = found.get(target)
    if (parts === undefined) found.set(target, parts = new Map())
    const part = effect.pseudoElement ?? ''
    let names = parts.get(part)
    if (names === undefined) parts.set(part, names = new Set())
    for (const frame of effect.getKeyframes()) for (const name of Object.keys(frame)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(name)) names.add(kebab(name))
  }
  return found
}

/** Elements of a drawing from a file that would act on the whole copy, not only draw where the drawing is used. */
const ACTING = new Set(['style', 'script', 'foreignObject', 'iframe', 'link'])

/** Takes out of a drawing what styles or runs beyond itself, and every address outside the copy. */
function inertDrawing (drawing: Element): void {
  for (const element of Array.from(drawing.querySelectorAll('*'))) if (ACTING.has(element.localName)) element.remove()
  for (const element of [drawing, ...Array.from(drawing.querySelectorAll('*'))]) {
    for (const { name, value } of Array.from(element.attributes)) {
      const outside = /(^|:)href$/.test(name) ? !/^(#|data:)/.test(value.trim()) : /url\(\s*["']?(?!["'\s]|#|data:)/i.test(value)
      if (outside || /^on/i.test(name)) element.removeAttribute(name)
    }
  }
}

export function copyPage (options: CopyOptions): PageCopy {
  const { view } = options
  const { document } = view
  const root = document.documentElement
  const inert = document.implementation.createHTMLDocument('')
  const { print } = options
  const width = print?.width ?? view.innerWidth
  const height = print?.height ?? view.innerHeight

  // An address is named by a number until its bytes are here, after a word no text of the page can foresee.
  const place = `orivon-picture-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
  const links: Array<Promise<string | null>> = []
  const numbers = new Map<string, number>()
  const later = (data: Promise<string | null>): string => `${place}:${String(links.push(data) - 1)};`
  const link = (address: string): string => {
    let number = numbers.get(address)
    if (number === undefined) {
      number = links.push(options.data(address)) - 1
      numbers.set(address, number)
    }
    return `${place}:${String(number)};`
  }

  const source: StyleSource = { view, media: options.media, link, foreign: options.foreign, page: print }
  const { css, states } = styleText(source)
  const base = document.baseURI
  const rules: string[] = []
  const symbols: Array<Promise<string>> = []
  let parts = 0

  const marked = new Map<Element, string[]>()
  const mark = (element: Element, name: string): void => { marked.set(element, [...(marked.get(element) ?? []), name]) }
  for (const name of states) {
    if (name === 'root') { mark(root, name); continue }
    try { for (const element of Array.from(document.querySelectorAll(name === 'defined' ? ':not(:defined)' : `:${name}`))) mark(element, name === 'defined' ? 'undefined' : name) } catch { /* not a state this browser has */ }
  }
  const moving = animated(document)
  const rootStyle = view.getComputedStyle(root)
  const body = document.body as HTMLElement | null
  const bodyStyle = body === null ? undefined : view.getComputedStyle(body)
  const plain = (style: CSSStyleDeclaration): boolean => style.backgroundImage === 'none' && /^(transparent|rgba\(\d+, \d+, \d+, 0\))$/.test(style.backgroundColor)
  // The page's background is painted on the whole window, whichever of the two has it.
  const painted = !plain(rootStyle) ? rootStyle : bodyStyle
  const scrolling = document.scrollingElement ?? root

  const partRule = (copy: Element, pseudo: string, text: string): void => {
    let part = copy.getAttribute(PART_ATTRIBUTE)
    if (part === null) copy.setAttribute(PART_ATTRIBUTE, part = String(++parts))
    rules.push(`[${PART_ATTRIBUTE}="${part}"]${pseudo}{${text}}`)
  }

  /** The element that puts the box it is added to where the page has scrolled it. */
  const marker = (left: number, top: number, across: number, down: number): Element => {
    const element = inert.createElement('orivon-mark')
    element.setAttribute(MARK_ATTRIBUTE, '')
    element.setAttribute('style', `all:initial!important;display:block!important;position:absolute!important;visibility:hidden!important;pointer-events:none!important;left:${String(left)}px!important;top:${String(top)}px!important;` +
      `width:${String(left === 0 ? 1 : across)}px!important;height:${String(top === 0 ? 1 : down)}px!important;scroll-initial-target:nearest!important`)
    return element
  }

  /** An image of `data` in the box `element` has. */
  const pictured = (element: Element, data: string): Element => {
    const image = inert.createElement('img')
    image.setAttribute('src', data)
    image.setAttribute('alt', '')
    const style = view.getComputedStyle(element)
    image.setAttribute('style', everything(style, source, base))
    return image
  }

  const frame = (element: Element): Element => {
    let inner: PageView | null = null
    try {
      const found = (element as HTMLIFrameElement).contentDocument
      inner = found?.documentElement === null ? null : (found?.defaultView ?? null) as PageView | null
    } catch { /* another site's */ }
    if (inner === null || (options.depth ?? 0) > 4 || inner.innerWidth === 0 || inner.innerHeight === 0) return pictured(element, BLANK)
    const own = inner
    const { print: _paper, ...rest } = options
    const copy = copyPage({ ...rest, view: own, media: (query) => query === '' || own.matchMedia(query).matches, depth: (options.depth ?? 0) + 1 })
    return pictured(element, later(copy.svg.then(svgAddress)))
  }

  /** A field whose text is scrolled, as a box that holds the text: an image cannot scroll a field. */
  const scrolledField = (element: HTMLTextAreaElement | HTMLInputElement): Element => {
    const box = inert.createElement('div')
    const one = element.localName === 'input'
    box.textContent = one && element.type === 'password' ? '\u2022'.repeat(element.value.length) : element.value + (one ? '' : '\n')
    const style = view.getComputedStyle(element)
    box.setAttribute('style', `${everything(style, source, base, element)}${barless(element, style) ? 'scrollbar-width:none!important;' : ''}overflow:${one ? 'hidden' : 'auto'}!important;position:relative!important;${one ? `line-height:${String(element.clientHeight)}px!important;padding-top:0!important;padding-bottom:0!important;` : ''}`)
    box.appendChild(marker(element.scrollLeft, element.scrollTop, element.clientWidth, element.clientHeight))
    return box
  }

  /** The nodes drawn inside `element`: of its shadow tree, or of what a slot is given, where it has one. */
  const inside = (element: Element): Iterable<Node> => {
    if (element.shadowRoot !== null) return Array.from(element.shadowRoot.childNodes)
    if (element.localName === 'slot' && typeof (element as HTMLSlotElement).assignedNodes === 'function') {
      const given = (element as HTMLSlotElement).assignedNodes()
      if (given.length > 0) return given
    }
    return Array.from(element.childNodes)
  }

  const copyOf = (node: Node, whole: boolean): Node[] => {
    if (node.nodeType === 3 || node.nodeType === 4) return [inert.createTextNode(xmlText(node.nodeValue ?? ''))]
    if (!isElement(node)) return []
    if (node !== root && node !== body && ofTheShim(node)) return []
    const name = node.localName
    const html = node.namespaceURI === XHTML
    if (html) {
      if (name === 'iframe' || name === 'frame' || name === 'webview') return [frame(node)]
      if (name === 'object' || name === 'embed') {
        const address = name === 'object' ? (node as HTMLObjectElement).data : (node as HTMLEmbedElement).src
        let document: Document | null = null
        try { document = (node as HTMLObjectElement).contentDocument } catch { /* another site's */ }
        if (document !== null && document !== undefined) return [frame(node)]
        return [pictured(node, address === '' ? BLANK : link(address))]
      }
      if (name === 'canvas') return [pictured(node, canvasPicture(node as HTMLCanvasElement) ?? BLANK)]
      if (name === 'video') {
        const video = node as HTMLVideoElement
        const shown = video.readyState >= 2 && (video.currentTime > 0 || !video.paused || video.poster === '') ? drawnPicture(document, video, video.videoWidth, video.videoHeight) : null
        return [pictured(node, shown ?? (video.poster === '' ? BLANK : link(video.poster)))]
      }
      if ((name === 'textarea' || name === 'input') && (node.scrollTop > 0 || node.scrollLeft !== 0)) return [scrolledField(node as HTMLTextAreaElement)]
      if (name === 'source' && node.parentElement?.localName === 'picture') return []
    }

    const copy = inert.importNode(node, false)
    for (const { name: attribute } of Array.from(copy.attributes)) {
      if (attribute.startsWith('on') || (html && DROPPED.has(attribute)) || (!/^[A-Za-z_][\w.-]*$/.test(attribute) && !/^(xlink:href|xml:lang|xml:space)$/.test(attribute))) copy.removeAttribute(attribute)
      else {
        const value = copy.getAttribute(attribute) ?? ''
        if (xmlText(value) !== value) copy.setAttribute(attribute, xmlText(value))
      }
    }
    if (html && VOID_OF_CONTENT.has(name)) {
      copy.removeAttribute('href')
      return [copy]
    }

    const given = marked.get(node)
    if (given !== undefined) copy.setAttribute(STATE_ATTRIBUTE, given.join(' '))
    let style = ''
    const add = (property: string, value: string): void => { style += `${property}:${value}!important;` }
    const every = whole || node.shadowRoot !== null
    const before: Node[] = []

    if (every) {
      style = everything(view.getComputedStyle(node), source, base, node)
      // On paper a box of the page's width takes the paper's.
      if (print !== undefined && /^(block|flex|grid|list-item|flow-root|table)/.test(view.getComputedStyle(node).display)) for (const size of ['width', 'height', 'inline-size', 'block-size']) add(size, 'auto')
      for (const pseudo of ['::before', '::after']) {
        const drawn = view.getComputedStyle(node, pseudo)
        if (drawn.content !== 'none' && drawn.content !== 'normal' && drawn.content !== '') partRule(copy, pseudo, everything(drawn, source, base))
      }
      if (html && (name === 'input' || name === 'textarea') && node.matches(':placeholder-shown')) partRule(copy, '::placeholder', everything(view.getComputedStyle(node, '::placeholder'), source, base))
    } else {
      const own = node.getAttribute('style')
      if (own !== null) style = `${declarations(xmlText(own), base, source).replace(/;?\s*$/, '')};`
    }

    if (html) {
      if (name === 'img') {
        const image = node as HTMLImageElement
        const address = image.currentSrc === '' ? image.src : image.currentSrc
        if (address !== '' && image.complete && image.naturalWidth > 0) {
          const own = address.startsWith('blob:') ? drawnPicture(document, image, image.naturalWidth, image.naturalHeight) : null
          copy.setAttribute('src', own ?? (address.startsWith('data:') ? address : link(address)))
          // The bytes alone do not say at what density the page draws them.
          if (image.srcset !== '' || node.parentElement?.localName === 'picture') {
            const drawn = view.getComputedStyle(node)
            add('width', drawn.width)
            add('height', drawn.height)
          }
        }
      } else if (name === 'input') {
        const input = node as HTMLInputElement
        if (input.type === 'checkbox' || input.type === 'radio') copy.toggleAttribute('checked', input.checked)
        else if (input.type === 'image') { if (input.src !== '') copy.setAttribute('src', link(input.src)) } else if (input.type !== 'file') copy.setAttribute('value', xmlText(input.value))
      } else if (name === 'option') copy.toggleAttribute('selected', (node as HTMLOptionElement).selected)
      if (copy.hasAttribute('background')) copy.setAttribute('background', link(new URL(copy.getAttribute('background') ?? '', base).href))
    } else if (name === 'image' || name === 'use' || name === 'feImage') {
      const address = node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? ''
      if (address !== '' && !address.startsWith('#') && !address.startsWith('data:')) {
        copy.removeAttribute('xlink:href')
        const at = new URL(address, base)
        if (name !== 'use') copy.setAttribute('href', link(at.href))
        // A browser draws no <use> of another origin's file.
        else if (ownOrigin(at)) copy.setAttribute('href', `#${symbol(at.href)}`)
        else copy.removeAttribute('href')
      }
    }

    if (print !== undefined && !print.backgrounds) {
      const drawn = view.getComputedStyle(node)
      if (drawn.printColorAdjust === 'exact') mark(node, 'exact')
      else {
        const darker = forPaper(drawn.color)
        if (darker !== undefined) add('color', darker)
      }
      if (marked.has(node)) copy.setAttribute(STATE_ATTRIBUTE, (marked.get(node) ?? []).join(' '))
    }

    // What no rule of the page says: the ring of the focus, an open dialog in front of the page.
    if (!every && node === document.activeElement && node.matches(':focus-visible')) {
      const drawn = view.getComputedStyle(node)
      for (const property of ['outline-style', 'outline-width', 'outline-color', 'outline-offset']) add(property, drawn.getPropertyValue(property))
    }
    const raised = (selector: string): boolean => { try { return node.matches(selector) } catch { return false } }
    if (html && (raised(':modal') || raised(':popover-open'))) {
      style = everything(view.getComputedStyle(node), source, base)
      add('z-index', TOP)
      copy.removeAttribute('popover')
      const behind = view.getComputedStyle(node, '::backdrop')
      const backdrop = inert.createElement('orivon-mark')
      backdrop.setAttribute(MARK_ATTRIBUTE, '')
      backdrop.setAttribute('style', `${everything(behind, source, base)}content:normal!important;display:block!important;position:fixed!important;inset:0!important;width:auto!important;height:auto!important;z-index:${TOP}!important`)
      before.push(backdrop)
    }
    for (const [part, names] of moving.get(node) ?? []) {
      const drawn = view.getComputedStyle(node, part === '' ? undefined : part)
      const text = declarations(Array.from(names, (property) => `${property}:${drawn.getPropertyValue(property)}!important;`).join(''), base, source)
      if (part === '') style += text
      else partRule(copy, part, text)
    }

    if (name === 'textarea' && html) copy.appendChild(inert.createTextNode(xmlText((node as HTMLTextAreaElement).value)))
    else for (const child of inside(node)) for (const made of copyOf(child, every)) copy.appendChild(made)

    if (node === root || node === body) {
      if (painted === (node === root ? rootStyle : bodyStyle)) add('background', 'none')
      // The window scrolls in the place of these two.
      if (node === root || rootStyle.overflow === 'visible' || print !== undefined) add('overflow', 'visible')
      if (node === root && rootStyle.display === 'block') add('display', 'flow-root')
    }
    if (html && node !== scrolling && node !== root && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
      const drawn = view.getComputedStyle(node)
      if (/auto|scroll|hidden/.test(drawn.overflow) && node.clientWidth > 0 && name !== 'select') {
        if (node.scrollLeft !== 0 || node.scrollTop !== 0) {
          if (drawn.position === 'static') add('position', 'relative')
          copy.appendChild(marker(node.scrollLeft, node.scrollTop, node.clientWidth, node.clientHeight))
        }
        if (barless(node as HTMLElement, drawn)) add('scrollbar-width', 'none')
      }
    }
    if (style !== '') copy.setAttribute('style', style)
    return [...before, copy]
  }

  function ownOrigin (at: URL): boolean {
    // A frame with no address of its own has its parent's, which its base names.
    const home = new URL(/^(about|data):/.test(document.URL) ? base : document.URL)
    return at.protocol === home.protocol && at.host === home.host
  }

  /** A drawing of another file, brought into the copy under a name of its own. */
  const drawings = new Map<string, string>()
  function symbol (address: string): string {
    let id = drawings.get(address)
    if (id === undefined) {
      drawings.set(address, id = `orivon-drawing-${String(drawings.size)}`)
      const [file = '', fragment = ''] = address.split('#')
      const named = id
      symbols.push(options.text(file).then((text) => {
        const found = text === null ? null : new view.DOMParser().parseFromString(inertText(view, text), 'image/svg+xml').getElementById(decodeURIComponent(fragment))
        if (found === null) return ''
        found.id = named
        inertDrawing(found)
        return new view.XMLSerializer().serializeToString(found)
      }).catch(() => ''))
    }
    return id
  }

  const [copied] = copyOf(root, false)
  const scheme = rootStyle.colorScheme
  const wanted = document.querySelector('meta[name="color-scheme" i]')?.getAttribute('content') ?? ''
  const schemes = scheme === 'normal' ? wanted : scheme
  const isDark = /\bdark\b/.test(schemes) && (!/\blight\b/.test(schemes) || options.media('(prefers-color-scheme: dark)'))
  const barAcross = view.innerWidth - root.clientWidth >= 1
  const barDown = view.innerHeight - root.clientHeight >= 1 && document.compatMode !== 'BackCompat'
  let frameStyle = `all:initial;display:block;position:relative;width:${String(width)}px;height:${String(height)}px;overflow-x:${barDown ? 'scroll' : 'hidden'};overflow-y:${barAcross ? 'scroll' : 'hidden'};color-scheme:${isDark ? 'dark' : 'light'};`
  for (const name of ['scrollbar-color', 'scrollbar-width']) frameStyle += `${name}:${rootStyle.getPropertyValue(name)};`
  if (painted !== undefined && !plain(painted)) {
    for (const name of ['background-color', 'background-image', 'background-position', 'background-repeat', 'background-size']) frameStyle += `${name}:${painted.getPropertyValue(name)};`
    const area = root.getBoundingClientRect()
    if (painted.backgroundImage.includes('gradient') && painted.backgroundSize === 'auto' && painted.backgroundAttachment !== 'fixed') frameStyle += `background-size:${String(area.width)}px ${String(area.height)}px;`
    frameStyle += `background-attachment:${painted.backgroundAttachment === 'fixed' ? 'scroll' : 'local'};`
    frameStyle = declarations(frameStyle, base, source)
  }
  if (print !== undefined) {
    frameStyle = `all:initial;display:block;position:relative;width:${String(width)}px;color-scheme:light;`
    if (print.backgrounds && painted !== undefined && !plain(painted)) for (const name of ['background-color', 'background-image', 'background-repeat', 'background-size', 'background-position']) frameStyle += `${name}:${painted.getPropertyValue(name)};`
    frameStyle = declarations(frameStyle, base, source)
  }
  const wrapper = inert.createElement('div')
  wrapper.setAttribute('style', frameStyle)
  if (copied !== undefined) wrapper.appendChild(copied)
  if (print === undefined && (scrolling.scrollLeft !== 0 || scrolling.scrollTop !== 0)) wrapper.appendChild(marker(scrolling.scrollLeft, scrolling.scrollTop, root.clientWidth, Math.min(height, root.clientHeight)))
  const text = new view.XMLSerializer().serializeToString(wrapper)
  const quirks = document.compatMode === 'BackCompat' ? 'table{font-size:initial;font-weight:initial;font-style:initial;font-variant:initial;line-height:initial;white-space:initial;text-align:initial}' : ''
  const inkless = print === undefined || print.backgrounds ? '' : ['', '::before', '::after'].map((part) => `*:not([${STATE_ATTRIBUTE}~="exact"])${part}`).join(',') + '{background-color:transparent!important;background-image:none!important;box-shadow:none!important}'
  const sheet = `${quirks}${css}\n${rules.join('\n')}\n${inkless}*,*::before,*::after{animation:none!important;transition:none!important}`

  const finish = async (): Promise<string> => {
    const drawn = (await Promise.all(symbols)).join('')
    const data = await Promise.all(links)
    const whole = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" style="font-size:${rootStyle.fontSize}">` +
      `<style>${xmlText(sheet).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>${drawn === '' ? '' : `<defs>${drawn}</defs>`}` +
      `<foreignObject x="0" y="0" width="${String(print === undefined && barAcross ? root.clientWidth : width)}" height="${String(print === undefined && barDown ? root.clientHeight : height)}" style="overflow:visible">${text}</foreignObject></svg>`
    return whole.replace(new RegExp(`${place}:(\\d+);`, 'g'), (_token, number: string) => data[Number(number)] ?? 'data:,')
  }
  return { svg: finish(), width, height, base: isDark ? '#121212' : undefined }
}

/** The address of an SVG document an image loads: `data:`, since a browser keeps a page from reading what it draws of a `blob:` one with a document in it. */
export function svgAddress (svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${svg.replace(/[%#"'<>&\t\n\r]/g, (character) => `%${character.charCodeAt(0).toString(16).padStart(2, '0')}`)}`
}
