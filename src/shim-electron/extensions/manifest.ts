// The manifest of an extension, read from its folder and checked as Chromium checks it (the messages are Electron 44's),
// its id as Chromium makes one, and Chrome's match patterns.

/** What an extension is read and hashed with: the realm's Node layer, which reads the app's own files. */
export interface ExtensionFiles {
  readonly read: (path: string) => string | undefined
  readonly bytes: (path: string) => Uint8Array | undefined
  readonly exists: (path: string) => boolean
  readonly isDirectory: (path: string) => boolean
  readonly sha256: (text: string | Uint8Array) => Uint8Array
}

export interface ContentScript {
  readonly matches: readonly string[]
  readonly excludeMatches: readonly string[]
  readonly js: readonly string[]
  readonly css: readonly string[]
  readonly runAt: 'document_start' | 'document_end' | 'document_idle'
  readonly allFrames: boolean
  readonly world: 'ISOLATED' | 'MAIN'
  readonly matchAboutBlank: boolean
}

export interface ReadManifest {
  /** The manifest as written, `__MSG_x__` in its name and description read from `_locales`. */
  readonly manifest: Record<string, any>
  readonly name: string
  readonly version: string
  readonly id: string
  readonly contentScripts: readonly ContentScript[]
  /** What Chromium warns of and loads all the same. */
  readonly warnings: readonly string[]
}

const PERMISSIONS = new Set(('activeTab alarms background bookmarks browsingData clipboardRead clipboardWrite contextMenus cookies debugger declarativeContent declarativeNetRequest ' +
  'declarativeNetRequestFeedback declarativeNetRequestWithHostAccess desktopCapture downloads favicon fontSettings gcm geolocation history identity idle management nativeMessaging ' +
  'notifications offscreen pageCapture power printing printingMetrics privacy proxy readingList runtime scripting search sessions sidePanel storage system.cpu system.display ' +
  'system.memory system.storage tabCapture tabGroups tabs topSites tts ttsEngine unlimitedStorage userScripts webAuthenticationProxy webNavigation webRequest webRequestBlocking').split(' '))

const VERSION = 'Required value \'version\' is missing or invalid. It must be between 1-4 dot-separated integers each between 0 and 65536.'

const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Chromium's id of bytes: the first 16 bytes of their SHA-256, each hex digit written `a` to `p`. */
export function idOf (bytes: string | Uint8Array, sha256: ExtensionFiles['sha256']): string {
  return Array.from(sha256(bytes).slice(0, 16), (byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('')
}

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text.replace(/\s+/g, '')), (character) => character.charCodeAt(0))

/** A pattern of `matches`, as a test of an address; `undefined` for a text that is no pattern. */
export function matchPattern (pattern: string): ((address: string) => boolean) | string {
  if (pattern === '<all_urls>') return (address) => /^(https?|file|ftp|wss?|data|urn):/i.test(address)
  const scheme = /^([a-z*][a-z0-9+.-]*):\/\//i.exec(pattern)?.[1]
  if (scheme === undefined) return 'Missing scheme separator.'
  if (!/^(\*|https?|file|ftp|wss?|chrome-extension)$/.test(scheme)) return 'Invalid scheme.'
  const rest = pattern.slice(scheme.length + 3)
  const slash = rest.indexOf('/')
  if (slash === -1) return 'Empty path.'
  const host = rest.slice(0, slash)
  const path = rest.slice(slash)
  if (scheme !== 'file' && host === '') return 'Invalid host.'
  if (host.includes('*') && host !== '*' && !/^\*\.[^*]+$/.test(host)) return 'Invalid host wildcard.'
  const escaped = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  const [hostname = '', port] = host.split(/:(?=\d+$|\*$)/)
  const pathTest = new RegExp(`^${path.split('*').map(escaped).join('.*')}$`)
  return (address) => {
    let url: URL
    try { url = new URL(address) } catch { return false }
    const protocol = url.protocol.slice(0, -1)
    if (scheme === '*' ? protocol !== 'http' && protocol !== 'https' : protocol !== scheme) return false
    if (scheme !== 'file' && hostname !== '*') {
      if (hostname.startsWith('*.') ? url.hostname !== hostname.slice(2) && !url.hostname.endsWith(hostname.slice(1)) : url.hostname !== hostname) return false
      if (port !== undefined && port !== '*' && (url.port || (protocol === 'https' ? '443' : '80')) !== port) return false
    }
    return pathTest.test(url.pathname + url.search)
  }
}

function readContentScripts (manifest: Record<string, any>, files: ExtensionFiles, root: string): ContentScript[] {
  const listed = manifest['content_scripts']
  if (listed === undefined) return []
  if (!Array.isArray(listed)) throw new Error('Invalid value for \'content_scripts\'.')
  return listed.map((entry: unknown, at) => {
    if (!isObject(entry)) throw new Error(`Invalid value for 'content_scripts[${String(at)}]'.`)
    const matches: unknown = entry['matches']
    if (!Array.isArray(matches) || matches.length === 0) throw new Error(`Invalid value for 'content_scripts[${String(at)}].matches'.`)
    for (const [index, pattern] of matches.entries()) {
      const read = matchPattern(String(pattern))
      if (typeof read === 'string') throw new Error(`Invalid value for 'content_scripts[${String(at)}].matches[${String(index)}]': ${read}`)
    }
    const listOf = (key: string): string[] => Array.isArray(entry[key]) ? entry[key].map(String) : []
    const js = listOf('js')
    const css = listOf('css')
    for (const [kind, names] of [['JavaScript', js], ['CSS', css]] as const) {
      for (const name of names) if (!files.exists(joined(root, name))) throw new Error(`Could not load ${kind} '${name}' for ${kind === 'CSS' ? 'content script' : 'script'}.`)
    }
    const runAt = entry['run_at']
    return {
      matches: matches.map(String),
      excludeMatches: listOf('exclude_matches'),
      js,
      css,
      runAt: runAt === 'document_start' || runAt === 'document_end' ? runAt : 'document_idle',
      allFrames: entry['all_frames'] === true,
      world: entry['world'] === 'MAIN' ? 'MAIN' : 'ISOLATED',
      matchAboutBlank: entry['match_about_blank'] === true || entry['match_origin_as_fallback'] === true
    }
  })
}

/** `name` under `root`, with no `..` leaving it. */
export function joined (root: string, name: string): string {
  const parts: string[] = []
  for (const part of name.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `${root.replace(/\/+$/, '')}/${parts.join('/')}`
}

/** The messages of `_locales/<locale>`, by name in lower case; the UI language's first, then `default_locale`'s. */
export function readMessages (files: ExtensionFiles, root: string, manifest: Record<string, any>, language: string): Map<string, any> {
  const messages = new Map<string, any>()
  const spelled = language.replace('-', '_')
  for (const locale of [String(manifest['default_locale'] ?? ''), spelled.split('_')[0] ?? '', spelled]) {
    if (locale === '') continue
    const text = files.read(joined(root, `_locales/${locale}/messages.json`))
    if (text === undefined) continue
    try {
      for (const [name, message] of Object.entries(JSON.parse(text) as Record<string, any>)) messages.set(name.toLowerCase(), message)
    } catch {}
  }
  return messages
}

/** Reads the extension in `path`, or throws the error Electron rejects `loadExtension` with, less its prefix. */
export function readExtension (files: ExtensionFiles, path: string, language: string): ReadManifest {
  const text = files.read(joined(path, 'manifest.json'))
  if (text === undefined) throw new Error('Manifest file is missing or unreadable')
  let parsed: unknown
  try { parsed = JSON.parse(text.replace(/^﻿/, '')) } catch (error) { throw new Error(`Manifest is not valid JSON.  ${(error as Error).message}`) }
  if (!isObject(parsed)) throw new Error('Manifest file is invalid')
  if (typeof parsed['name'] !== 'string' || parsed['name'] === '') throw new Error('Required value \'name\' is missing or invalid.')
  const version = parsed['version']
  if (typeof version !== 'string' || !/^\d+(\.\d+){0,3}$/.test(version) || version.split('.').some((part) => Number(part) > 65535)) throw new Error(VERSION)
  const made = parsed['manifest_version']
  if (made === undefined) throw new Error('Missing \'manifest_version\' key. Its value must be an integer either 2 or 3. See developer.chrome.com/extensions/manifestVersion for details.')
  if (!Number.isInteger(made) || made < 2) throw new Error('Invalid value for \'manifest_version\'.')
  const warnings: string[] = []
  if (made > 3) warnings.push(`The maximum currently-supported manifest version is 3, but this is ${String(made)}.  Certain features may not work as expected.`)
  for (const permission of Array.isArray(parsed['permissions']) ? parsed['permissions'] : []) {
    if (typeof permission === 'string' && !PERMISSIONS.has(permission) && !permission.includes('://') && permission !== '<all_urls>') warnings.push(`Permission '${permission}' is unknown.`)
  }
  const contentScripts = readContentScripts(parsed, files, path)
  const background = parsed['background']
  if (isObject(background)) {
    const named = [background['service_worker'], background['page'], ...Array.isArray(background['scripts']) ? background['scripts'] : []].filter((name) => typeof name === 'string')
    if (named.some((name) => !files.exists(joined(path, name)))) throw new Error('Could not load background script \'\'.')
  }
  const messages = readMessages(files, path, parsed, language)
  const local = (value: unknown): unknown => typeof value === 'string' ? value.replace(/__MSG_(\w+)__/g, (whole, key: string) => String(messages.get(key.toLowerCase())?.message ?? whole)) : value
  const manifest: Record<string, any> = { ...parsed, name: local(parsed['name']) }
  if (parsed['description'] !== undefined) manifest['description'] = local(parsed['description'])
  const key = parsed['key']
  let id: string
  try {
    id = idOf(typeof key === 'string' ? fromBase64(key) : path, files.sha256)
  } catch {
    throw new Error('Value \'key\' is missing or invalid.')
  }
  return { manifest, name: String(manifest['name']), version, id, contentScripts, warnings }
}
