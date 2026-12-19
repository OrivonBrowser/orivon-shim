// `tls.rootCertificates`: the list Node ships, as PEM strings laid out as Node lays them out (72 characters to a line,
// no line break after the END line). ./root-certificates.generated.ts holds each certificate as one line of base64, so a
// bundle that holds the list has no line break in it for every certificate; the layout is rebuilt here. Both calls are
// marked pure: a bundle in which nothing reads the list drops the data and this file with it.

import { ROOT_CERTIFICATE_BODIES } from './root-certificates.generated.js'

/** One certificate's base64 as the PEM Node's list holds it. */
export function rootCertificatePem (body: string): string {
  return `-----BEGIN CERTIFICATE-----\n${(body.match(/.{1,72}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----`
}

/** Frozen, as Node freezes its own. */
export const ROOT_CERTIFICATES: readonly string[] = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ ROOT_CERTIFICATE_BODIES.map(rootCertificatePem))
