// `app.importCertificate` and `select-client-certificate`. An imported PKCS#12 file is kept in memory for the run. The
// requests Chromium makes in Electron (`net.request`, `net.fetch`, `session.fetch`; marked `CHROMIUM_REQUEST`) that bring
// no certificate of their own ask here for one (`src/shim/net/tls.ts`), and Node's `tls` and `https` do not, as there:
// the app's `select-client-certificate` listeners choose, and with none that calls `preventDefault` the first is taken,
// once for each host and port. The browser presents it only where the server asks; the shim is not told whether it
// did, so the event fires as the connection is made.

import { BadPassword, BadPkcs12, readPkcs12 } from './pkcs12.js'

export const CLIENT_CERTIFICATE = Symbol.for('orivon.tls.clientCertificate')
export const CHROMIUM_REQUEST = Symbol.for('orivon.tls.chromiumRequest')

/** Chromium's `net::ERR_*` codes, as `importCertificate` calls back. */
export const IMPORT = { ok: 0, noFile: -1, badPassword: -701, invalidFile: -708 } as const

interface Imported { readonly pfx: Uint8Array, readonly password: string, readonly certificates: readonly object[] }

export interface CertificateDeps {
  /** The realm the Node layer runs in, where the choice is asked. */
  readonly global: object
  readonly read: (path: string) => Promise<Uint8Array>
  /** `crypto.X509Certificate` of the realm's Node layer, to fill each entry's fields. */
  readonly x509: () => (new (der: Uint8Array) => any) | undefined
  /** `app.listenerCount` and `app.emit`. */
  readonly app: { listenerCount: (name: string) => number, emit: (name: string, ...args: unknown[]) => unknown }
}

export interface ClientCertificateChoice { readonly pfx: Uint8Array, readonly passphrase: string }

const seconds = (date: string): number => Math.floor(Date.parse(date) / 1000)

function principal (text: string): Record<string, unknown> {
  const fields = new Map<string, string[]>()
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) fields.set(line.slice(0, at), [...fields.get(line.slice(0, at)) ?? [], line.slice(at + 1)])
  }
  const one = (name: string): string => fields.get(name)?.[0] ?? ''
  return { commonName: one('CN'), organizations: fields.get('O') ?? [], organizationUnits: fields.get('OU') ?? [], locality: one('L'), state: one('ST'), country: one('C') }
}

function pem (der: Uint8Array): string {
  const text = btoa(Array.from(der, (byte) => String.fromCharCode(byte)).join(''))
  return `-----BEGIN CERTIFICATE-----\n${text.replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`
}

/** Electron's `Certificate` of one DER certificate; only `data` where the realm cannot parse it. */
function entry (der: Uint8Array, X509: CertificateDeps['x509']): object {
  const data = pem(der)
  try {
    const Certificate = X509()
    if (Certificate === undefined) return { data }
    const parsed = new Certificate(der)
    const subject = principal(parsed.subject)
    const issuer = principal(parsed.issuer)
    const fingerprint = `sha256/${btoa(String.fromCharCode(...String(parsed.fingerprint256).split(':').map((pair) => Number.parseInt(pair, 16))))}`
    return {
      data, subject, issuer, subjectName: subject.commonName, issuerName: issuer.commonName,
      serialNumber: String(parsed.serialNumber).toUpperCase(), validStart: seconds(parsed.validFrom), validExpiry: seconds(parsed.validTo), fingerprint
    }
  } catch {
    return { data }
  }
}

export function createImportCertificate (deps: CertificateDeps): (options: unknown, callback?: (result: number) => void) => void {
  const imported: Imported[] = []
  // What was chosen for each server, kept until another file is imported.
  const chosenFor = new Map<string, Promise<ClientCertificateChoice | undefined>>()

  async function choose (host: string, port: number): Promise<ClientCertificateChoice | undefined> {
    if (imported.length === 0) return undefined
    const server = `${host}:${port}`
    let choice = chosenFor.get(server)
    if (choice === undefined) {
      choice = ask(server)
      chosenFor.set(server, choice)
    }
    return await choice
  }

  async function ask (server: string): Promise<ClientCertificateChoice | undefined> {
    const list = imported.map((each) => each.certificates[0] ?? {})
    const found = (chosen: object | undefined): ClientCertificateChoice | undefined => {
      // The entry itself first: two files may hold one certificate. A copy of an entry is matched by its `data`.
      const data = (certificate: object | undefined): unknown => (certificate as { data?: unknown } | undefined)?.data
      const from = imported.find((each) => each.certificates.includes(chosen as object)) ?? imported.find((each) => data(each.certificates[0]) === data(chosen))
      return from === undefined ? undefined : { pfx: from.pfx, passphrase: from.password }
    }
    let prevented = false
    let answer: (choice: ClientCertificateChoice | undefined) => void = () => {}
    const answered = new Promise<ClientCertificateChoice | undefined>((resolve) => { answer = resolve })
    const event = { preventDefault: () => { prevented = true }, get defaultPrevented () { return prevented } }
    try {
      deps.app.emit('select-client-certificate', event, null, server, list,
        (chosen?: object) => { answer(chosen === undefined || chosen === null ? undefined : found(chosen)) })
    } catch (error) {
      // A listener that throws is an uncaught exception of the app, and the default choice stands.
      queueMicrotask(() => { throw error })
      return found(list[0])
    }
    return prevented ? await answered : found(list[0])
  }

  return (options, callback) => {
    if (typeof options !== 'object' || options === null) {
      throw new TypeError(`Error processing argument at index 0, conversion failure from ${options === undefined || options === null || typeof options === 'string' ? String(options) : ''}`)
    }
    const { certificate, password } = options as { certificate?: unknown, password?: unknown }
    const run = async (): Promise<number> => {
      if (typeof certificate !== 'string' || certificate === '') return IMPORT.noFile
      let file: Uint8Array
      try { file = new Uint8Array(await deps.read(certificate)) } catch { return IMPORT.noFile }
      const secret = typeof password === 'string' ? password : ''
      try {
        const certificates = (await readPkcs12(file, secret)).map((der) => entry(der, deps.x509))
        if (!imported.some((each) => each.pfx.length === file.length && each.pfx.every((byte, at) => byte === file[at]))) imported.push({ pfx: file, password: secret, certificates })
        chosenFor.clear()
        ;(deps.global as { [CLIENT_CERTIFICATE]?: typeof choose })[CLIENT_CERTIFICATE] = choose
        return IMPORT.ok
      } catch (error) {
        if (error instanceof BadPassword) return IMPORT.badPassword
        if (error instanceof BadPkcs12) return IMPORT.invalidFile
        throw error
      }
    }
    // Nothing of the file or its password is in what is reported.
    void run().catch(() => IMPORT.invalidFile).then((result) => { callback?.(result) })
  }
}
