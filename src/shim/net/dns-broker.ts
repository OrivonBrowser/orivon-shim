// The one call `dns` makes to the browser: `orivon.net.lookup`, with the denial it can name. `lookup` and the
// resolver calls that ask for an address (`resolve4`, `resolve6`) both go through it, so a refusal reads alike.

import { getOrivon } from '../orivon-global.js'
import type { LookupAddress } from '../../contracts/handles.js'

/** True for a value shaped enough like a 'denied' rejection to be worth enriching below -- the real, closed-enum validation still happens downstream in toNodeError's own isOrivonError, which this does not attempt to duplicate. */
function looksDenied (error: unknown): error is { name?: unknown, code: 'denied' } {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'denied'
}

/**
 * Names a `net.lookup` 'denied' for a ported app's benefit, WITHOUT the
 * broker's own reply saying anything new. `checkLookup` (../broker/policy/
 * lookup.ts) answers the same uniform, detail-free 'denied' regardless of
 * WHY -- no held network grant at all, a held grant whose pattern does not
 * name this host, or (d-0031, docs/open-questions.md A190/A193) a held
 * `https.connect` that was never eligible in the first place, because
 * `checkConnectSecure` verifies by certificate and never resolves a name.
 * Telling the last of those apart from the other two needs information the
 * broker's reply is not allowed to carry -- so this reads
 * `orivon.app.grants()` instead, which the app already has a standing,
 * legitimate right to query about ITSELF (capability-api.ts's own
 * `OrivonApp.grants`), rather than inventing a new channel from the broker.
 *
 * BEST-EFFORT ONLY. A `grants()` failure, or a held-grant set that does not
 * match the https-connect-only shape, falls back to the ordinary generic
 * message -- this must never replace or hide the real denial with a guess
 * that turns out wrong, only add to it when the answer is certain.
 */
async function describeLookupDenial (hostname: string, syscall: string): Promise<string> {
  try {
    const held = await getOrivon().app.grants()
    const hasRawConnect = held.some((grant) => grant.capability === 'tcp.connect' || grant.capability === 'udp.send')
    const hasHttpsOnly = !hasRawConnect && held.some((grant) => grant.capability === 'https.connect')
    if (hasHttpsOnly) {
      return `orivon-node-shim: ${syscall} denied ${hostname} -- https.connect does not authorise DNS ` +
        'lookup (it verifies by certificate, never by resolved address); hold tcp.connect or udp.send ' +
        'to resolve a hostname (docs/open-questions.md A193)'
    }
  } catch {
    // Best-effort context only, per this function's own header -- a
    // grants() failure must not replace or hide the real lookup denial.
  }
  return `orivon-node-shim: ${syscall} denied ${hostname}`
}

/**
 * Every address the browser resolves `hostname` to, in its order. A denial is thrown as a `denied` value that says
 * why when it can (`syscall` is the Node call it worded as: `getaddrinfo`, `queryA`); any other failure is thrown as
 * the browser gave it.
 */
export async function brokerAddresses (hostname: string, syscall: string): Promise<readonly LookupAddress[]> {
  try {
    return await getOrivon().net.lookup({ hostname })
  } catch (error) {
    if (looksDenied(error)) {
      // Read, never spread: a real `Error` instance keeps `message` (and,
      // absent an explicit override, `name`) as OWN but NON-ENUMERABLE
      // properties, so `{ ...error }` silently drops them -- a plain
      // property read does not, regardless of enumerability or where in
      // the prototype chain the value sits.
      const name = typeof error.name === 'string' ? error.name : 'OrivonError'
      throw { name, code: 'denied', message: await describeLookupDenial(hostname, syscall) }
    }
    throw error
  }
}
