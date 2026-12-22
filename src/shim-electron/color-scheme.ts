// What `nativeTheme.themeSource` does to the page. In Electron it changes what `prefers-color-scheme` matches; a page
// cannot change that, so while the source is `light` or `dark`: each media rule that asks for the scheme, in the sheets
// the page can read, present and later ones, is rewritten to a condition that holds or does not; a `MediaQueryList`
// for the scheme answers the chosen one and fires `change`; and the root's `color-scheme` is set, for form controls and
// `light-dark()`. Every original is put back for `system`. A sheet of another origin served without CORS cannot be read.

export type Scheme = 'light' | 'dark' | undefined

interface MediaListLike { mediaText: string }

interface RuleLike {
  readonly media?: MediaListLike
  readonly cssRules?: ArrayLike<RuleLike>
  readonly styleSheet?: SheetLike | null
}

interface SheetLike {
  readonly media?: MediaListLike
  readonly cssRules: ArrayLike<RuleLike>
}

type QueryList = EventTarget & { readonly matches: boolean, readonly media: string }

export interface SchemeRealm {
  matchMedia?: (query: string) => QueryList
  readonly document?: Document | undefined
  readonly CSSStyleSheet?: { prototype: object } | undefined
  readonly MediaQueryListEvent?: new (type: string, init: { media: string, matches: boolean }) => Event
  readonly MutationObserver?: typeof MutationObserver
}

const FEATURE = /\(\s*prefers-color-scheme\s*(?::\s*(dark|light)\s*)?\)/gi

/** `query` with each test of the scheme replaced by a condition that holds, or never does, for `scheme`. */
export function rewriteQuery (query: string, scheme: 'light' | 'dark'): string {
  return query.replace(FEATURE, (_all, asked: string | undefined) =>
    asked === undefined || asked.toLowerCase() === scheme ? '(min-width: 0px)' : '(min-width: 9999999px)')
}

const asksForScheme = (query: string): boolean => query.search(FEATURE) !== -1

/**
 * Takes over the realm's `matchMedia` for the scheme, before any code of the app runs, and answers the function that
 * sets the scheme of the page: `undefined` for the person's own.
 */
export function createColorScheme (realm: SchemeRealm): (scheme: Scheme) => void {
  let forced: Scheme
  const real = typeof realm.matchMedia === 'function' ? realm.matchMedia.bind(realm) : undefined
  /** Each media list rewritten, with the text it had. */
  const originals = new Map<MediaListLike, string>()
  const lists = new Set<WeakRef<QueryList>>()
  const told = new WeakMap<QueryList, { native: () => boolean, last: boolean }>()
  let watching: MutationObserver | undefined
  let hooked = false
  let rootScheme: string | undefined

  const rewriteList = (list: MediaListLike | undefined): void => {
    if (list === undefined || typeof list.mediaText !== 'string') return
    const original = originals.get(list) ?? list.mediaText
    if (!asksForScheme(original)) return
    if (forced === undefined) {
      list.mediaText = original
      originals.delete(list)
    } else {
      originals.set(list, original)
      list.mediaText = rewriteQuery(original, forced)
    }
  }
  const rewriteRules = (rules: ArrayLike<RuleLike>): void => {
    for (let at = 0; at < rules.length; at++) {
      const rule = rules[at]
      if (rule === undefined) continue
      rewriteList(rule.media)
      if (rule.styleSheet != null) rewriteSheet(rule.styleSheet)
      if (rule.cssRules !== undefined) rewriteRules(rule.cssRules)
    }
  }
  function rewriteSheet (sheet: SheetLike): void {
    rewriteList(sheet.media)
    let rules: ArrayLike<RuleLike>
    // A sheet of another origin refuses to be read.
    try { rules = sheet.cssRules } catch { return }
    rewriteRules(rules)
  }
  const rewriteAll = (): void => {
    const document = realm.document
    if (document === undefined) return
    for (const sheet of [...Array.from(document.styleSheets ?? []), ...document.adoptedStyleSheets ?? []]) rewriteSheet(sheet as unknown as SheetLike)
  }

  /** A sheet the app fills through the object model is rewritten as it is filled. */
  const hook = (): void => {
    const prototype = realm.CSSStyleSheet?.prototype as Record<string, ((...args: unknown[]) => unknown) | undefined> | undefined
    if (hooked || prototype === undefined) return
    hooked = true
    const after = (sheet: unknown): void => { if (forced !== undefined) rewriteSheet(sheet as SheetLike) }
    for (const name of ['insertRule', 'replaceSync', 'replace']) {
      const own = prototype[name]
      if (own === undefined) continue
      prototype[name] = function (this: unknown, ...args: unknown[]) {
        const answered = own.apply(this, args)
        if (answered instanceof Promise) return answered.then((value: unknown) => { after(this); return value })
        after(this)
        return answered
      }
    }
  }

  const watch = (): void => {
    const document = realm.document
    const Observer = realm.MutationObserver
    if (watching !== undefined || Observer === undefined || document?.documentElement == null) return
    watching = new Observer(rewriteAll)
    watching.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['media', 'href', 'disabled'] })
    // A linked sheet is readable once it has loaded, which no mutation tells.
    document.addEventListener('load', rewriteAll, true)
  }

  const unwatch = (): void => {
    watching?.disconnect()
    watching = undefined
    realm.document?.removeEventListener('load', rewriteAll, true)
  }

  const answer = (query: string, native: () => boolean): boolean => forced === undefined ? native() : real?.(rewriteQuery(query, forced)).matches === true

  if (real !== undefined) {
    realm.matchMedia = (query: string): QueryList => {
      const list = real(query)
      if (!asksForScheme(String(query))) return list
      const asked = String(query)
      const nativeGet = (): boolean => real(asked).matches
      const state = { native: nativeGet, last: false }
      state.last = answer(asked, nativeGet)
      told.set(list, state)
      lists.add(new WeakRef(list))
      // Added before any of the app's, so a change of the person's own setting is held back while the app has chosen.
      list.addEventListener('change', (event) => {
        if (!event.isTrusted) return
        if (forced !== undefined) event.stopImmediatePropagation()
        else state.last = (event as Event & { matches: boolean }).matches
      })
      if (forced !== undefined) Object.defineProperty(list, 'matches', { configurable: true, get: () => answer(asked, nativeGet) })
      return list
    }
  }

  /** Makes each list answer for the scheme, and fires `change` on those whose answer moved. */
  const tellLists = (): void => {
    for (const ref of lists) {
      const list = ref.deref()
      const state = list === undefined ? undefined : told.get(list)
      if (list === undefined || state === undefined) { lists.delete(ref); continue }
      if (forced === undefined) delete (list as { matches?: boolean }).matches
      else Object.defineProperty(list, 'matches', { configurable: true, get: () => answer(list.media, state.native) })
      const now = list.matches
      if (now === state.last) continue
      state.last = now
      const Event_ = realm.MediaQueryListEvent
      list.dispatchEvent(Event_ === undefined ? Object.assign(new Event('change'), { matches: now, media: list.media }) : new Event_('change', { media: list.media, matches: now }))
    }
  }

  return (scheme) => {
    if (scheme === forced) return
    forced = scheme
    const root = (realm.document?.documentElement as HTMLElement | undefined)?.style
    if (root !== undefined) {
      if (scheme === undefined) root.colorScheme = rootScheme ?? ''
      else {
        rootScheme ??= root.colorScheme
        root.colorScheme = scheme
      }
    }
    if (scheme === undefined) {
      unwatch()
      for (const list of [...originals.keys()]) rewriteList(list)
      rootScheme = undefined
    } else {
      hook()
      watch()
      rewriteAll()
    }
    tellLists()
  }
}
