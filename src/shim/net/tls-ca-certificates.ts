// `tls.getCACertificates`: the four lists Node 24 answers, as far as a page can know them. `bundled` is the list
// Node ships (`tls.rootCertificates`, ./root-certificates.ts); `default` is the list an app set, or the
// bundled one while it has set none; `system` and `extra` are empty, because the browser's store and the environment's
// extra certificates are not something a page can read, and Node answers `extra` with an empty list when the
// environment names none. The browser verifies a connection against its own store whichever list `default` shows
// (./tls-default-ca.ts says what a connection sends). `default` is the list as it stands now; a `secureContext` holds the
// one that stood when the context was made (./tls-context.ts), as Node's does.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { configuredCACertificates } from './tls-default-ca.js'
import { bundledRootCertificates } from './root-certificates.js'

/** Node's `util.inspect` of a string, cut at 128 characters as ERR_INVALID_ARG_VALUE cuts it. */
function inspectedString (value: string): string {
  const quote = !value.includes("'") ? "'" : !value.includes('"') ? '"' : !value.includes('`') && !value.includes('${') ? '`' : "'"
  const escaped = value.replace(/[\\'\x00-\x1f\x7f-\x9f]/g, (char) => {
    if (char === '\\') return '\\\\'
    if (char === "'") return quote === "'" ? "\\'" : char
    const named: Record<string, string> = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r' }
    return named[char] ?? `\\x${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  })
  const inspected = `${quote}${escaped}${quote}`
  return inspected.length > 128 ? `${inspected.slice(0, 128)}...` : inspected
}

let defaultCopy: readonly string[] | undefined
const system: readonly string[] = Object.freeze([])
const extra: readonly string[] = Object.freeze([])

/** The bundled list, as its own frozen copy: Node answers `default` with an array of its own while an app has set none. */
function bundledDefault (): readonly string[] {
  defaultCopy ??= Object.freeze([...bundledRootCertificates()])
  return defaultCopy
}

/** `tls.getCACertificates([type])`: `'default'` unless the type says otherwise; the answer is frozen and the same array each call. */
export function getCACertificates (type: unknown = 'default'): readonly string[] {
  if (typeof type !== 'string') throw invalidArgType('type', 'of type string', type)
  switch (type) {
    case 'default': return configuredCACertificates() ?? bundledDefault()
    case 'bundled': return bundledRootCertificates()
    case 'system': return system
    case 'extra': return extra
    default: throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'type' is invalid. Received ${inspectedString(type)}`)
  }
}
