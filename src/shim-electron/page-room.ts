// Takes a strip at the top of the page for the menu bar, which Electron takes off the window's content.
//
// A tab's viewport cannot be made smaller, so the document is: while the page does not scroll, its root is the box
// under the strip, and holds the fixed and absolute elements too; a page that scrolls is pushed down instead, its
// fixed elements staying where they are. `vh` lengths, which follow the viewport, are written to leave the strip out,
// in the sheets that can be read, in inline styles and in rules added later. Each written length reads a property
// that is unset while there is no bar, so it is then the length the app wrote.

export const ROOM_PROPERTY = '--orivon-menubar-height'

const UNIT = /(?<![\w.#-])(-?(?:\d*\.)?\d+)((?:d|s|l)?vh)(?![\w-])/gi

/** `value` with each `vh` length less the strip's share of it, or `value` itself. */
export function withoutStrip (value: string): string {
  if (!/vh/i.test(value) || value.includes(ROOM_PROPERTY) || value.includes('url(')) return value
  return value.replace(UNIT, (length, amount: string) => `calc(${length} - var(${ROOM_PROPERTY}, 0px) * ${String(Number(amount) / 100)})`)
}

function rewriteStyle (style: CSSStyleDeclaration | undefined): void {
  if (style === undefined) return
  for (const name of Array.from(style)) {
    const value = style.getPropertyValue(name)
    const next = withoutStrip(value)
    if (next !== value) style.setProperty(name, next, style.getPropertyPriority(name))
  }
}

function rewriteRule (rule: CSSRule | undefined): void {
  if (rule === undefined) return
  rewriteStyle((rule as CSSStyleRule).style)
  for (const inner of Array.from((rule as CSSGroupingRule).cssRules ?? [])) rewriteRule(inner)
}

function rewriteSheet (sheet: CSSStyleSheet): void {
  try {
    for (const rule of Array.from(sheet.cssRules)) rewriteRule(rule)
  } catch {
    // A sheet of another origin cannot be read.
  }
}

/** The window whose page gives the strip up. */
export interface RoomPage {
  readonly document?: Document | undefined
  readonly CSSStyleSheet?: typeof CSSStyleSheet | undefined
  readonly MutationObserver?: typeof MutationObserver | undefined
  readonly ResizeObserver?: typeof ResizeObserver | undefined
}

export interface PageRoom {
  /** Takes `height` pixels off the top of the page; `0` gives them back. */
  take: (height: number) => void
}

export function createPageRoom (page: RoomPage): PageRoom {
  let height = 0
  let pushed = false
  let sheet: CSSStyleSheet | undefined
  let watching: Array<{ disconnect: () => void }> = []
  let followed = false

  const rules = (): string => {
    const size = `${String(height)}px`
    return `:root { ${ROOM_PROPERTY}: ${size}; }\n` + (pushed
      ? `html:root { box-sizing: border-box !important; padding-top: ${size} !important; }`
      : `html:root { box-sizing: border-box !important; margin-top: ${size} !important; height: calc(100% - ${size}) !important; transform: translate(0) !important; }`)
  }

  const apply = (): void => {
    const document = page.document
    const Sheet = page.CSSStyleSheet
    if (document === undefined || Sheet === undefined) return
    sheet ??= new Sheet()
    sheet.replaceSync(height === 0 ? '' : rules())
    if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  }

  const rewriteAll = (): void => {
    const document = page.document
    if (document === undefined) return
    for (const one of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) if (one !== sheet) rewriteSheet(one)
    for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) rewriteStyle(element.style)
  }

  /** A page that scrolls cannot be the box under the strip, or its scrolled content would be that box's overflow. */
  const settle = (): void => {
    const root = page.document?.scrollingElement ?? page.document?.documentElement
    if (height === 0 || pushed || root == null || root.scrollHeight - root.clientHeight <= 1) return
    pushed = true
    apply()
  }

  /** Rules a script adds to a sheet change no element, so the calls that add them are followed. */
  const followRules = (): void => {
    const prototype = page.CSSStyleSheet?.prototype
    if (followed || prototype === undefined) return
    followed = true
    const { insertRule, replaceSync, replace } = prototype
    if (typeof insertRule === 'function') {
      prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number): number {
        const at = insertRule.call(this, rule, index)
        if (height !== 0 && this !== sheet) rewriteRule(this.cssRules[at])
        return at
      }
    }
    if (typeof replaceSync === 'function') {
      prototype.replaceSync = function (this: CSSStyleSheet, text: string): void {
        replaceSync.call(this, text)
        if (height !== 0 && this !== sheet) rewriteSheet(this)
      }
    }
    if (typeof replace === 'function') {
      prototype.replace = async function (this: CSSStyleSheet, text: string): Promise<CSSStyleSheet> {
        const done = await replace.call(this, text)
        if (height !== 0) rewriteSheet(this)
        return done
      }
    }
  }

  const changed = (changes: MutationRecord[]): void => {
    let styles = false
    for (const change of changes) {
      const target = change.target as HTMLElement
      if (change.type === 'attributes') {
        rewriteStyle(target.style)
      } else if (target.nodeName === 'STYLE' || target.parentNode?.nodeName === 'STYLE') {
        styles = true
      } else {
        for (const node of Array.from(change.addedNodes)) {
          const element = node as HTMLElement
          if (element.nodeType !== 1) continue
          if (element.nodeName === 'STYLE' || element.nodeName === 'LINK') styles = true
          for (const each of [element, ...Array.from(element.querySelectorAll<HTMLElement>('[style]'))]) rewriteStyle(each.style)
        }
      }
    }
    if (styles) rewriteAll()
    settle()
  }

  const watch = (): void => {
    const document = page.document
    if (document?.documentElement == null) return
    if (page.MutationObserver !== undefined) {
      const observer = new page.MutationObserver(changed)
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style'] })
      watching.push(observer)
    }
    if (page.ResizeObserver !== undefined && document.body != null) {
      const resize = new page.ResizeObserver(settle)
      resize.observe(document.body)
      watching.push(resize)
    }
    // A linked sheet is readable once it has loaded, which changes no element.
    const loaded = (event: Event): void => {
      if ((event.target as Node | null)?.nodeName === 'LINK') rewriteAll()
      settle()
    }
    document.addEventListener('load', loaded, true)
    watching.push({ disconnect: () => { document.removeEventListener('load', loaded, true) } })
  }

  return {
    take (next) {
      if (next === height) return
      const was = height
      height = next
      if (next === 0) pushed = false
      apply()
      if (next === 0) {
        for (const watcher of watching) watcher.disconnect()
        watching = []
      } else if (was === 0) {
        followRules()
        rewriteAll()
        watch()
        settle()
      }
    }
  }
}
