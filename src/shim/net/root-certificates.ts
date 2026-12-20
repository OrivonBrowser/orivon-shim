// `tls.rootCertificates`: the list Node ships, as PEM strings laid out as Node lays them out (72 characters to a line,
// no line break after the END line). ./root-certificates.generated.ts holds each certificate as one line of base64, so a
// bundle that holds the list has no line break in it for every certificate; the layout is rebuilt here, the first time the
// list is asked for. `ROOT_CERTIFICATES` is that list for the named export `rootCertificates`, which a module binding
// cannot defer: its call is marked pure, so a bundle in which nothing names that export drops it, and the data with it
// when nothing reads the list at all.

import { ROOT_CERTIFICATE_BODIES } from './root-certificates.generated.js'

/** One certificate's base64 as the PEM Node's list holds it. */
export function rootCertificatePem (body: string): string {
  return `-----BEGIN CERTIFICATE-----\n${(body.match(/.{1,72}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----`
}

let built: readonly string[] | undefined

/** The list, built on the first call and the same frozen array after it, as Node freezes its own. */
export function bundledRootCertificates (): readonly string[] {
  built ??= Object.freeze(ROOT_CERTIFICATE_BODIES.map(rootCertificatePem))
  return built
}

export const ROOT_CERTIFICATES: readonly string[] = /* @__PURE__ */ bundledRootCertificates()
