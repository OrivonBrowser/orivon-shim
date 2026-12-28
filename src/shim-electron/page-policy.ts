// The `Content-Security-Policy` of a document the shim runs itself. The browser applies the Web3site's policy to it and
// its own `<meta>` ones, but never the header of a handler's answer, and it cannot tell the text of an injected script from
// the shim's own `eval`: so whether each script of the document may run is asked here, as a browser asks it. `'unsafe-eval'`
// is the browser's, and `'unsafe-hashes'` is taken for absent.

import { meetsIntegrity } from './integrity.js'

type Policy = ReadonlyMap<string, readonly string[]>

export interface PagePolicy {
  /** Whether a `<script>` with this text runs. */
  readonly inline: (nonce: string, text: string) => Promise<boolean>
  /** Whether an `on...` attribute runs. */
  readonly attributes: () => boolean
  /** Whether a `javascript:` address runs: a browser judges it as it does a script element. */
  readonly javascriptAddress: () => boolean
  /** Whether the script at `url`, written in the document with this `integrity`, runs; `redirected` where a redirect led there. */
  readonly external: (url: URL, nonce: string, integrity?: string | null, redirected?: boolean) => boolean
  /** Whether a form of the document is sent to `url`. */
  readonly submits: (url: URL) => boolean
  /** Whether the page may ask for `url` (`fetch`, `XMLHttpRequest`); `redirected` where a redirect led there. */
  readonly connect: (url: URL, redirected?: boolean) => boolean
}

const parse = (text: string): Policy => {
  const made = new Map<string, readonly string[]>()
  for (const each of text.split(';')) {
    const [name = '', ...sources] = each.trim().split(/\s+/)
    if (name !== '' && !made.has(name.toLowerCase())) made.set(name.toLowerCase(), sources)
  }
  return made
}

/** The policies of a document: those of the answer's header, which a comma parts, and those of its `<meta>` elements. */
export function policiesOf (document: Document, header: string | null): string[] {
  const metas = Array.from(document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]'), (meta) => meta.getAttribute('content') ?? '')
  return [...header?.split(',') ?? [], ...metas]
}

/** What the `sandbox` directives of the header leave a document, or `undefined` where there is none. A `<meta>` cannot sandbox. */
export function sandboxOf (header: string | null): readonly string[] | undefined {
  const lists = (header?.split(',') ?? []).flatMap((text) => { const tokens = parse(text).get('sandbox'); return tokens === undefined ? [] : [tokens.map((token) => token.toLowerCase())] })
  return lists.length === 0 ? undefined : lists.reduce((all, each) => all.filter((token) => each.includes(token)))
}

/** Whether a document whose `<meta>` policies are these may run a script the shim holds: by its text, or by `eval`. */
export function runsHeld (metas: readonly string[]): boolean {
  return metas.map(parse).every((policy) => {
    const list = policy.get('script-src') ?? policy.get('default-src')
    return list === undefined || has(list, "'unsafe-inline'") || has(list, "'unsafe-eval'")
  })
}

const PORTS: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }
const WEB = new Set(['http:', 'https:', 'ws:', 'wss:'])
const schemeMatches = (source: string, scheme: string): boolean => source === scheme || (source === 'http:' && scheme === 'https:') || (source === 'ws:' && WEB.has(scheme))

/** Whether the source expression `source` of a document at `self` takes `url`. A browser matches no path after a redirect. */
function takes (source: string, url: URL, self: URL, redirected = false): boolean {
  if (source === '*') return WEB.has(url.protocol) || url.protocol === self.protocol
  if (source.toLowerCase() === "'self'") return schemeMatches(self.protocol, url.protocol) && url.host === self.host && self.protocol !== 'data:'
  if (/^[a-z][a-z\d+.-]*:$/i.test(source)) return schemeMatches(source.toLowerCase(), url.protocol)
  const parts = /^(?:([a-z][a-z\d+.-]*):\/\/)?(\*|(?:\*\.)?[^/:*']+)(?::(\d+|\*))?(\/[^?#]*)?$/i.exec(source)
  if (parts === null) return false
  const [, scheme, host = '', port, path] = parts
  if (!schemeMatches(scheme === undefined ? self.protocol : `${scheme.toLowerCase()}:`, url.protocol)) return false
  const name = host.toLowerCase()
  const asked = url.hostname.toLowerCase()
  if (name !== '*' && (name.startsWith('*.') ? !asked.endsWith(name.slice(1)) : asked !== name)) return false
  const given = url.port === '' ? PORTS[url.protocol] ?? '' : url.port
  if (port !== '*' && given !== (port ?? PORTS[url.protocol] ?? '')) return false
  return redirected || path === undefined || (path.endsWith('/') ? url.pathname.startsWith(path) : url.pathname === path)
}

const NONCE_OR_HASH = /^'(nonce-|sha(256|384|512)-)/i
const strict = (list: readonly string[]): boolean => list.some((source) => NONCE_OR_HASH.test(source) || source.toLowerCase() === "'strict-dynamic'")
const has = (list: readonly string[], word: string): boolean => list.some((source) => source.toLowerCase() === word)
const nonced = (list: readonly string[], nonce: string): boolean => nonce !== '' && list.includes(`'nonce-${nonce}'`)

/** Whether every digest `integrity` names is one the list holds, which lets a script file run as its nonce would. */
const pinned = (list: readonly string[], integrity: string | null | undefined): boolean => {
  const digests = (integrity ?? '').split(/\s+/).filter((each) => /^sha(256|384|512)-/i.test(each)).map((each) => `'${each.replace(/\?.*$/, '')}'`)
  return digests.length > 0 && digests.every((digest) => list.includes(digest))
}

/** `policies` as a document at `address` is held to them: every one must let a script run. */
export function pagePolicy (policies: readonly string[], address: string): PagePolicy {
  const all = policies.map(parse)
  const self = new URL(address)
  /** The list each policy has for `directive`, where it has one. */
  const lists = (directive: string): Array<readonly string[]> => all.flatMap((policy) => {
    const list = policy.get(directive) ?? policy.get('script-src') ?? policy.get('default-src')
    return list === undefined ? [] : [list]
  })
  const unsafeInline = (directive: string): boolean => lists(directive).every((list) => !strict(list) && has(list, "'unsafe-inline'"))
  return {
    inline: async (nonce, text) => {
      const bytes = new TextEncoder().encode(text)
      for (const list of lists('script-src-elem')) {
        if (!strict(list)) {
          if (has(list, "'unsafe-inline'")) continue
          return false
        }
        if (nonced(list, nonce)) continue
        const hashes = list.filter((source) => /^'sha(256|384|512)-/i.test(source)).map((source) => source.slice(1, -1))
        const matched = await Promise.all(hashes.map(async (hash) => await meetsIntegrity(hash, bytes)))
        if (!matched.includes(true)) return false
      }
      return true
    },
    // `form-action` has no directive it falls back to.
    submits: (url) => all.every((policy) => policy.get('form-action')?.some((source) => takes(source, url, self)) ?? true),
    attributes: () => unsafeInline('script-src-attr'),
    javascriptAddress: () => unsafeInline('script-src-elem'),
    external: (url, nonce, integrity, redirected) => lists('script-src-elem').every((list) => nonced(list, nonce) || pinned(list, integrity) || (!has(list, "'strict-dynamic'") && list.some((source) => takes(source, url, self, redirected)))),
    connect: (url, redirected) => all.every((policy) => (policy.get('connect-src') ?? policy.get('default-src'))?.some((source) => takes(source, url, self, redirected)) !== false)
  }
}
