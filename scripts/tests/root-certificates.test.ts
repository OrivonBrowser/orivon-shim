// The writer of src/shim/net/root-certificates.generated.ts: what it writes, what it refuses to write, and that the
// committed file is its output. The file is held to Node's own list in src/shim/net/tests/tls-ca-certificates.test.ts, which
// runs under the Node release the file names; what is held here holds under any Node.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROOT_CERTIFICATES } from '../../src/shim/net/root-certificates.js'
import { ROOT_CERTIFICATES_NODE_VERSION, ROOT_CERTIFICATE_BODIES } from '../../src/shim/net/root-certificates.generated.js'
import { OUTPUT_PATH, renderRootCertificates, writtenFor } from '../root-certificates.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../root-certificates.mjs', import.meta.url))

/** A certificate as Node lays it out: 72 characters to a line. */
const PEM = `-----BEGIN CERTIFICATE-----\n${'A'.repeat(72)}\n${'B'.repeat(72)}\nCC==\n-----END CERTIFICATE-----`

describe('renderRootCertificates', () => {
  it('writes a module that names the release and holds the base64 of each certificate on a line, in order', () => {
    const second = PEM.replace('AAAA', 'ZZZZ')
    const source = renderRootCertificates([PEM, second], '24.99.0')
    expect(writtenFor(source)).toBe('24.99.0')
    expect(source).toContain('the base64 of the 2 certificates')
    const first = `'${'A'.repeat(72)}${'B'.repeat(72)}CC=='`
    expect(source).toContain(`\n  ${first},\n  '${'ZZZZ'}${'A'.repeat(68)}${'B'.repeat(72)}CC=='\n]`)
    expect(source.split('\n').filter((line) => line.startsWith("  '"))).toHaveLength(2)
  })

  it('refuses an entry that is not a certificate in the layout Node writes', () => {
    for (const bad of ['', 'junk', PEM.replace('BEGIN', 'begin'), PEM.replace(/\n/g, '\r\n'), `${PEM}\n`, PEM.replace('AAAA', 'AA A'), PEM.replace('AAAA', "AA'A"), PEM.replace(`${'A'.repeat(72)}\n`, `${'A'.repeat(70)}\n`)]) {
      expect(() => renderRootCertificates([bad], '24.99.0'), JSON.stringify(bad)).toThrow(/not a PEM certificate/)
    }
  })

  it('writes the committed file from the list the file holds, and the list lays each body out as Node does', () => {
    expect(renderRootCertificates(ROOT_CERTIFICATES, ROOT_CERTIFICATES_NODE_VERSION)).toBe(readFileSync(`${ROOT}${OUTPUT_PATH}`, 'utf8'))
    expect(ROOT_CERTIFICATES).toHaveLength(ROOT_CERTIFICATE_BODIES.length)
    expect(ROOT_CERTIFICATES.every((pem) => pem.startsWith('-----BEGIN CERTIFICATE-----\n') && pem.endsWith('\n-----END CERTIFICATE-----') && !pem.includes('\n\n'))).toBe(true)
    expect(Object.isFrozen(ROOT_CERTIFICATES)).toBe(true)
  })
})

describe('the --check run', () => {
  const check = (): string => execFileSync(process.execPath, [SCRIPT, '--check'], { cwd: ROOT, encoding: 'utf8' })

  it('passes on the committed file under the release it names, and compares nothing under another', () => {
    const said = check()
    if (process.versions.node === ROOT_CERTIFICATES_NODE_VERSION) expect(said).toContain(`is the list of Node ${ROOT_CERTIFICATES_NODE_VERSION}: ${String(ROOT_CERTIFICATES.length)} certificates`)
    else expect(said).toContain('so nothing is compared')
  })
})
