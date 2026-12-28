// The `integrity` attribute, for a script or a style sheet the shim evaluates or writes into the page itself, which the
// browser is not there to check. As Subresource Integrity has it: of the algorithms the value names, the strongest counts,
// and any one of its digests may match; a value that names none that is known checks nothing.

const STRONGEST_FIRST = ['sha512', 'sha384', 'sha256'] as const

const base64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes)))
/** The URL alphabet is read as the standard one, and padding is not asked for. */
const plain = (digest: string): string => digest.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '')

export async function meetsIntegrity (value: string | null | undefined, bytes: Uint8Array): Promise<boolean> {
  const listed = (value ?? '').split(/\s+/).map((each) => /^(sha256|sha384|sha512)-([\w+/=-]+)/i.exec(each))
  const algorithm = STRONGEST_FIRST.find((name) => listed.some((match) => match?.[1]?.toLowerCase() === name))
  if (algorithm === undefined) return true
  const digest = plain(base64(await crypto.subtle.digest(algorithm.replace('sha', 'SHA-'), bytes as BufferSource)))
  return listed.some((match) => match?.[1]?.toLowerCase() === algorithm && plain(match[2] ?? '') === digest)
}
