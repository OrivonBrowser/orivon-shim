// The scripts written in a page, read as a browser reads HTML, by the numbers Vite gives them. A script that needs the
// page's helper is known by its text, which Vite hands to no plugin before it is asked for.

/** Elements whose content is text up to their own end tag, whatever stands in it. */
const TEXT_ONLY: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])

const blank = (char: string | undefined): boolean => char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f'

/** The end of `<!--` at `at`: `-->`, `--!>`, or, for a comment with nothing in it, `<!-->` and `<!--->`. */
function commentEnd (html: string, at: number): number {
  const empty = /^<!---?>/.exec(html.slice(at, at + 6))
  if (empty !== null) return at + empty[0].length
  const close = /--!?>/g
  close.lastIndex = at + 4
  return close.exec(html) === null ? html.length : close.lastIndex
}

/** The attributes of a tag from the end of its name, the first of each name, and where the tag ends. */
function attributesAt (html: string, from: number): { readonly attributes: ReadonlyMap<string, string>, readonly end: number } {
  const attributes = new Map<string, string>()
  let at = from
  while (at < html.length && html[at] !== '>') {
    if (blank(html[at]) || html[at] === '/') { at++; continue }
    const start = at++
    while (at < html.length && !blank(html[at]) && !'/>='.includes(html[at] as string)) at++
    const name = html.slice(start, at).toLowerCase()
    let value = ''
    let next = at
    while (blank(html[next])) next++
    if (html[next] === '=') {
      next++
      while (blank(html[next])) next++
      const quote = html[next]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, next + 1)
        at = close === -1 ? html.length : close + 1
        value = html.slice(next + 1, close === -1 ? html.length : close)
      } else {
        at = next
        while (at < html.length && !blank(html[at]) && html[at] !== '>') at++
        value = html.slice(next, at)
      }
    } else at = next
    if (!attributes.has(name)) attributes.set(name, value)
  }
  return { attributes, end: at + 1 }
}

/** Whether the tag at `at` is one of `name`: its name goes no further. */
const isTag = (html: string, at: number, name: string): boolean => html.slice(at, at + name.length).toLowerCase() === name && (blank(html[at + name.length]) || html[at + name.length] === '/' || html[at + name.length] === '>')

/**
 * Where the text of a script that begins at `from` ends: past the end tag of one written in a comment within it. Such a comment
 * ends at `-->` alone: a script's text is no HTML, where `--!>` would end one too.
 */
function scriptEnd (html: string, from: number): number {
  let commented = false
  let nested = false
  let tag = html.indexOf('<', from)
  let arrow = html.indexOf('-->', from)
  while (tag !== -1) {
    if (arrow !== -1 && arrow < tag) {
      commented = nested = false
      arrow = html.indexOf('-->', arrow + 3)
      continue
    }
    if (html.startsWith('!--', tag + 1)) {
      commented = true
      // Its own dashes may be those of its end.
      if (arrow !== -1 && arrow < tag + 2) arrow = html.indexOf('-->', tag + 2)
    } else if (isTag(html, tag + 1, 'script')) nested = commented
    else if (isTag(html, tag + 1, '/script')) {
      if (!nested) return tag
      nested = false
    }
    tag = html.indexOf('<', tag + 1)
  }
  return html.length
}

/** Where the text of any other element of `TEXT_ONLY` that begins at `from` ends. */
function textEnd (html: string, from: number, name: string): number {
  if (name === 'script') return scriptEnd(html, from)
  for (let tag = html.indexOf('</', from); tag !== -1; tag = html.indexOf('</', tag + 2)) if (isTag(html, tag + 2, name)) return tag
  return html.length
}

/** The text of each module script written in `html`, by the number Vite gives it: in a build (`built`) it counts more of the page than its dev server does. */
export function pageScripts (html: string, built: boolean): ReadonlyMap<number, string> {
  const scripts = new Map<number, string>()
  let index = -1
  let at = html.indexOf('<')
  while (at !== -1) {
    if (html.startsWith('<!--', at)) { at = html.indexOf('<', commentEnd(html, at)); continue }
    const tag = /^<(\/?)([a-z][^\s/>]*)/i.exec(html.slice(at, at + 64))
    if (tag === null) {
      // `<!doctype>`, `<?xml>` and `</ >` end at the first `>`; any other `<` is text.
      const close = /^<(?:[!?]|\/.)/.test(html.slice(at, at + 3)) ? html.indexOf('>', at) : at
      at = close === -1 ? -1 : html.indexOf('<', close + 1)
      continue
    }
    const name = (tag[2] as string).toLowerCase()
    const { attributes, end } = attributesAt(html, at + tag[0].length)
    // The page ended within the tag, which is then none.
    if (end > html.length) break
    at = end
    if (tag[1] === '') {
      const text = TEXT_ONLY.has(name) ? html.slice(end, at = textEnd(html, end, name)) : ''
      const own = name === 'script' && attributes.get('type') === 'module' && !attributes.has('vite-ignore') && (built || (!attributes.has('src') && text !== ''))
      if (own) scripts.set(++index, text)
      if (/url\(|image-set\(/.test(attributes.get('style') ?? '')) index++
      if (built && name === 'style' && text !== '') index++
    }
    at = html.indexOf('<', at)
  }
  return scripts
}
