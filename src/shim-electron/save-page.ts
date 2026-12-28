// `webContents.savePage(path, type)`, as Electron 44 writes the three kinds. `HTMLOnly` is the document as the site
// sent it. `HTMLComplete` is the page as it stands, with the pictures, scripts, style sheets and frames it names saved
// in `<name>_files` beside it and the other addresses made absolute; the style sheets are copied as they are.
// `MHTML` is one `multipart/related` file holding the page, without its scripts, and what it draws.

import type { ReadAddress, ReadResource } from './page-read.js'
import { writeMhtml, type MhtmlPart } from './save-mhtml.js'

export type SaveType = 'HTMLOnly' | 'HTMLComplete' | 'MHTML'

export interface SaveFs {
  writeFile: (path: string, data: Uint8Array | string) => Promise<void>
  mkdir?: ((path: string, options: { recursive: true }) => Promise<unknown>) | undefined
}

export interface SaveDeps {
  readonly document: Document
  readonly read: ReadAddress
  readonly fs: SaveFs
}

const TYPES: readonly string[] = ['HTMLOnly', 'HTMLComplete', 'MHTML']
const encode = (text: string): Uint8Array => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** What Electron refuses of the arguments, thrown or rejected the same way. */
export function checkSave (path: unknown, type: unknown): { path: string, type: SaveType } {
  if (typeof type !== 'string') throw new TypeError('Insufficient number of arguments.')
  if (!TYPES.includes(type)) throw new TypeError(`Error processing argument at index 1, conversion failure from ${type}`)
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Path must be absolute')
  return { path, type: type as SaveType }
}

const absolute = (value: string, base: string): string | undefined => {
  try { return new URL(value, base).href } catch { return undefined }
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'text/html': 'html', 'text/css': 'css', 'text/javascript': 'js', 'application/javascript': 'js', 'application/json': 'json',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico', 'font/woff': 'woff', 'font/woff2': 'woff2'
}

/** The name a saved resource is filed under: the address's last part, with the answer's extension where it has none. */
export function resourceName (url: string, type: string, taken: Set<string>): string {
  let last = ''
  try {
    const at = new URL(url)
    last = at.protocol === 'data:' || at.protocol === 'blob:' ? '' : decodeURIComponent(at.pathname.split('/').pop() ?? '')
  } catch {}
  last = last.replace(/[/\\:*?"<>|\x00-\x1f~]/g, '_').replace(/^\.+/, '').slice(-100)
  if (last === '') last = 'saved_resource'
  let dot = last.lastIndexOf('.')
  const extension = EXTENSIONS[type]
  if (dot <= 0 && extension !== undefined) { dot = last.length; last = `${last}.${extension}` }
  const stem = dot <= 0 ? last : last.slice(0, dot)
  const end = dot <= 0 ? '' : last.slice(dot)
  let name = last
  for (let count = 1; taken.has(name.toLowerCase()); count++) name = `${stem}(${String(count)})${end}`
  taken.add(name.toLowerCase())
  return name
}

/** A copy of the document that loads nothing: the elements of an inert document fetch no address set on them. */
function copyOf (document: Document): HTMLElement {
  const inert = document.implementation.createHTMLDocument('')
  return inert.importNode(document.documentElement, true)
}

function addContentType (root: HTMLElement): void {
  let head = root.querySelector('head')
  if (head === null) head = root.insertBefore(root.ownerDocument.createElement('head'), root.firstChild)
  for (const meta of Array.from(root.querySelectorAll('meta'))) {
    if (meta.hasAttribute('charset') || meta.getAttribute('http-equiv')?.toLowerCase() === 'content-type') meta.remove()
  }
  const meta = root.ownerDocument.createElement('meta')
  meta.setAttribute('http-equiv', 'Content-Type')
  meta.setAttribute('content', 'text/html; charset=UTF-8')
  head.insertBefore(meta, head.firstChild)
}

/** The elements of `root`, those inside a `<template>` left out, as their addresses are not the page's. */
const all = (root: Element, selector: string): Element[] => Array.from(root.querySelectorAll(selector))

const doctypeLine = (document: Document): string => document.doctype === null ? '' : `<!DOCTYPE ${document.doctype.name}>\n`
const savedFrom = (url: string): string => `<!-- saved from url=(${String(url.length).padStart(4, '0')})${url} -->\n`

/** The attributes whose resource is saved beside the page. */
const SAVED: ReadonlyArray<readonly [string, string]> = [
  ['img[src]', 'src'], ['input[type="image" i][src]', 'src'], ['script[src]', 'src'], ['link[rel~="stylesheet" i][href]', 'href'],
  ['link[rel~="icon" i][href]', 'href'], ['source[src]', 'src'], ['track[src]', 'src'], ['embed[src]', 'src'], ['object[data]', 'data'], ['body[background]', 'background']
]
/** The attributes made absolute: what they name is left where it is. */
const LINKS: ReadonlyArray<readonly [string, string]> = [['a[href]', 'href'], ['area[href]', 'href'], ['form[action]', 'action'], ['link[href]', 'href'], ['video[src]', 'src'], ['audio[src]', 'src'], ['video[poster]', 'poster']]

/** The frames of the live document, in the order the copy holds them, with the document of each one the page may read. */
function frameDocuments (document: Document): Array<Document | null> {
  return Array.from(document.querySelectorAll('iframe, frame'), (frame) => {
    try { return (frame as HTMLIFrameElement).contentDocument } catch { return null }
  })
}

interface Folder { readonly name: string, readonly taken: Set<string>, readonly files: Map<string, Uint8Array>, readonly saved: Map<string, string> }

/** The page of `document` with its resources put into `folder`; `inside` is `true` for a frame, itself in that folder. */
async function completePage (document: Document, folder: Folder, read: ReadAddress, inside: boolean, depth: number): Promise<string> {
  const root = copyOf(document)
  const base = document.baseURI
  const url = document.URL
  const prefix = inside ? './' : `./${folder.name}/`
  const save = async (address: string, kind: 'resource' | 'page' = 'resource', page?: string): Promise<string | undefined> => {
    const known = folder.saved.get(address)
    if (known !== undefined) return known
    let got: ReadResource | null = null
    if (kind === 'resource') got = await read(address)
    else if (page !== undefined) got = { bytes: encode(page), type: 'text/html' }
    if (got === null) return undefined
    const name = resourceName(address, got.type, folder.taken)
    folder.saved.set(address, name)
    folder.files.set(name, got.bytes)
    return name
  }
  const frames = frameDocuments(document)
  const copies = all(root, 'iframe, frame')
  for (const [index, frame] of copies.entries()) {
    const source = frame.getAttribute('src')
    const inner = frames[index]
    const address = inner !== null && inner !== undefined && inner.URL !== 'about:blank' ? inner.URL : source === null ? undefined : absolute(source, base)
    if (address === undefined) continue
    let name: string | undefined
    if (inner !== null && inner !== undefined && depth < 3) name = await save(address, 'page', await completePage(inner, folder, read, true, depth + 1))
    else name = await save(address)
    frame.setAttribute('src', name === undefined ? address : prefix + name)
  }
  for (const [selector, attribute] of SAVED) {
    for (const element of all(root, selector)) {
      const address = absolute(element.getAttribute(attribute) ?? '', base)
      if (address === undefined || (element.getAttribute(attribute) ?? '') === '') continue
      const name = await save(address)
      element.setAttribute(attribute, name === undefined ? address : prefix + name)
    }
  }
  for (const [selector, attribute] of LINKS) {
    for (const element of all(root, selector)) {
      const value = element.getAttribute(attribute) ?? ''
      if (value === '' || value.startsWith('#') || value.startsWith('./') || isScriptOrData(value)) continue
      const address = absolute(value, base)
      if (address !== undefined) element.setAttribute(attribute, address)
    }
  }
  for (const element of all(root, 'base[href]')) {
    const comment = root.ownerDocument.createComment(element.outerHTML)
    element.parentNode?.insertBefore(comment, element)
    element.setAttribute('href', '.')
  }
  addContentType(root)
  return `${doctypeLine(document)}${savedFrom(url)}${root.outerHTML}`
}

/** An address that holds its own content, which stays as written. */
const isScriptOrData = (value: string): boolean => value.startsWith('javascript:') || value.startsWith('vbscript:') || value.startsWith('data:')

/** `name` without its extension, plus `_files`. */
export function filesFolder (file: string): string {
  const dot = file.lastIndexOf('.')
  return `${dot <= 0 ? file : file.slice(0, dot)}_files`
}

const directory = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'

/** The absolute addresses a style sheet or a `style` attribute draws with: its `url()`s and, apart, its `@import`s. */
export function cssAddresses (css: string, base: string): { urls: string[], imports: string[] } {
  const urls: string[] = []
  const imports: string[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const pattern = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s;)]+))|url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/g
  for (const found of text.matchAll(pattern)) {
    const imported = found[1] ?? found[2] ?? found[3]
    const value = imported ?? found[4] ?? found[5] ?? found[6]
    if (value === undefined || value === '' || value.startsWith('#') || value.startsWith('data:')) continue
    const address = absolute(value, base)
    if (address !== undefined) (imported === undefined ? urls : imports).push(address)
  }
  return { urls, imports }
}

const DRAWN: ReadonlyArray<readonly [string, string]> = [['img[src]', 'src'], ['input[type="image" i][src]', 'src'], ['video[poster]', 'poster'], ['link[rel~="icon" i][href]', 'href'], ['body[background]', 'background'], ['object[data]', 'data'], ['embed[src]', 'src']]
const ABSOLUTE: ReadonlyArray<readonly [string, string]> = [['base[href]', 'href'], ...DRAWN, ...LINKS, ['link[rel~="stylesheet" i][href]', 'href'], ['source[src]', 'src'], ['video[src]', 'src'], ['audio[src]', 'src']]

async function addSheet (address: string, read: ReadAddress, parts: Map<string, MhtmlPart>, depth: number): Promise<void> {
  if (parts.has(address)) return
  const got = await read(address)
  if (got === null) return
  parts.set(address, { location: address, type: 'text/css', bytes: got.bytes })
  if (depth < 5) await addDrawn(decode(got.bytes), address, read, parts, depth + 1)
}

async function addPicture (address: string, read: ReadAddress, parts: Map<string, MhtmlPart>): Promise<void> {
  if (parts.has(address) || address.startsWith('data:')) return
  const got = await read(address)
  if (got !== null) parts.set(address, { location: address, type: got.type === '' ? 'application/octet-stream' : got.type, bytes: got.bytes })
}

async function addDrawn (css: string, base: string, read: ReadAddress, parts: Map<string, MhtmlPart>, depth: number): Promise<void> {
  const { urls, imports } = cssAddresses(css, base)
  for (const address of imports) await addSheet(address, read, parts, depth)
  for (const address of urls) await addPicture(address, read, parts)
}

/** Adds the page of `document` to `parts` (and what it draws), answering the address its frame element names it by. */
async function archivePage (document: Document, read: ReadAddress, parts: Map<string, MhtmlPart>, frames: MhtmlPart[], depth: number): Promise<MhtmlPart> {
  const root = copyOf(document)
  const base = document.baseURI
  const inner = frameDocuments(document)
  for (const [index, frame] of all(root, 'iframe, frame').entries()) {
    const own = inner[index]
    if (own === null || own === undefined || depth >= 3) {
      const address = absolute(frame.getAttribute('src') ?? '', base)
      if (address !== undefined && frame.getAttribute('src') !== null) frame.setAttribute('src', address)
      continue
    }
    const part = await archivePage(own, read, parts, frames, depth + 1)
    frames.push(part)
    frame.removeAttribute('srcdoc')
    frame.setAttribute('src', `cid:${String(part.id)}`)
  }
  for (const element of all(root, 'script, noscript')) element.remove()
  for (const element of all(root, '*')) {
    for (const { name } of Array.from(element.attributes)) if (name.startsWith('on')) element.removeAttribute(name)
  }
  for (const element of all(root, 'img, source')) { element.removeAttribute('srcset'); element.removeAttribute('sizes') }
  for (const [selector, attribute] of ABSOLUTE) {
    for (const element of all(root, selector)) {
      const value = element.getAttribute(attribute) ?? ''
      if (value === '' || value.startsWith('#') || isScriptOrData(value)) continue
      const address = absolute(value, base)
      if (address !== undefined) element.setAttribute(attribute, address)
    }
  }
  for (const [selector, attribute] of DRAWN) {
    for (const element of all(root, selector)) {
      const address = element.getAttribute(attribute)
      if (address !== null && address !== '') await addPicture(address, read, parts)
    }
  }
  for (const sheet of all(root, 'link[rel~="stylesheet" i][href]')) await addSheet(sheet.getAttribute('href') ?? '', read, parts, 0)
  for (const style of all(root, 'style')) await addDrawn(style.textContent ?? '', base, read, parts, 0)
  for (const styled of all(root, '[style]')) await addDrawn(styled.getAttribute('style') ?? '', base, read, parts, 0)
  addContentType(root)
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
  return { id: `frame-${random}@mhtml.blink`, location: document.URL, type: 'text/html', bytes: encode(`${doctypeLine(document).trimEnd()}${root.outerHTML}`) }
}

async function write (fs: SaveFs, path: string, data: Uint8Array | string): Promise<void> {
  await fs.mkdir?.(directory(path), { recursive: true })
  await fs.writeFile(path, data)
}

/** A page reads no `file:` address unless it is a file itself, so what it names by one is not read into the saved copy. */
const readingAs = (page: string, read: ReadAddress): ReadAddress =>
  /^file:/i.test(page) ? read : async (address) => /^\s*file:/i.test(address) ? null : await read(address)

export async function savePage (deps: SaveDeps, path: string, type: SaveType): Promise<void> {
  const { document, fs } = deps
  const read = readingAs(document.URL, deps.read)
  if (type === 'HTMLOnly') {
    const sent = /^(https?|data|blob|file):/i.test(document.URL) ? await read(document.URL.replace(/#.*$/s, '')) : null
    await write(fs, path, sent === null ? `${doctypeLine(document)}${document.documentElement.outerHTML}` : sent.bytes)
    return
  }
  if (type === 'HTMLComplete') {
    const file = path.slice(path.lastIndexOf('/') + 1)
    const folder: Folder = { name: filesFolder(file), taken: new Set(), files: new Map(), saved: new Map() }
    const page = await completePage(document, folder, read, false, 0)
    await write(fs, path, page)
    for (const [name, bytes] of folder.files) await write(fs, `${directory(path)}/${folder.name}/${name}`, bytes)
    return
  }
  const resources = new Map<string, MhtmlPart>()
  const frames: MhtmlPart[] = []
  const root = await archivePage(document, read, resources, frames, 0)
  await write(fs, path, writeMhtml({ url: document.URL, title: document.title, date: new Date(), parts: [root, ...resources.values(), ...frames] }))
}
