// `_tls_common` module target (module-map.ts): `SecureContext` and `createSecureContext` as `tls` exports them, and Node's own
// `translatePeerCertificate`, which turns the fields of a certificate a handle reports into the objects `getPeerCertificate`
// answers with.

import { SecureContext } from '../../net/tls-context.js'
import { createSecureContext } from '../../tls-engine/secure-context.js'
import { pinNames } from '../../pin-names.js'

type Certificate = Record<string, unknown> & { issuerCertificate?: unknown, infoAccess?: unknown }

/**
 * Translate some fields from the handle's C-friendly format into more idiomatic javascript object representations before
 * passing them back to the user. Can be used on any cert object.
 */
export function translatePeerCertificate (c: Certificate | null | undefined): Certificate | null {
  if (!c) {
    return null
  }

  if (c.issuerCertificate != null && c.issuerCertificate !== c) {
    c.issuerCertificate = translatePeerCertificate(c.issuerCertificate as Certificate)
  }
  if (c.infoAccess != null) {
    const info = c.infoAccess as string
    const access: Record<string, string[]> = { __proto__: null } as unknown as Record<string, string[]>
    c.infoAccess = access

    info.replace(/([^\n:]*):([^\n]*)(?:\n|$)/g, (_all: string, key: string, value: string) => {
      if (value.charCodeAt(0) === 0x22) {
        // Only certificate objects built internally come through here, and any value that contains a quote is a valid
        // JSON string literal, so this never throws.
        value = JSON.parse(value) as string
      }
      if (key in access) {
        access[key]?.push(value)
      } else {
        access[key] = [value]
      }
      return ''
    })
  }
  return c
}

export { SecureContext, createSecureContext }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ SecureContext, createSecureContext, translatePeerCertificate }, {
  createSecureContext: 'createSecureContext',
  translatePeerCertificate: 'translatePeerCertificate'
})
