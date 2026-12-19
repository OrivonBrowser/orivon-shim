// Writes the list of root certificates `tls.rootCertificates` answers, out of the Node that runs it:
//
//   node scripts/root-certificates.mjs           rewrites src/shim/net/root-certificates.generated.ts
//   node scripts/root-certificates.mjs --check   fails when the file is not what a rewrite by this Node would write
//
// The list is Node's own bundle of Mozilla's roots, so it changes with the Node release: the file names the release it
// was written from, and a check run by any other Node says so and compares nothing. CI runs the release the file names.
// The file holds the base64 of each certificate on one line, not the PEM: a PEM is laid out the way Node lays it out
// (net/root-certificates.ts writes it again), and a line break in the file would be a line of every bundle that holds it.
// Only net/root-certificates.ts imports it (src/shim/net/README.md says what reaches that).

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tls from 'node:tls'
import { isInvokedDirectly } from './cli.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

export const OUTPUT_PATH = 'src/shim/net/root-certificates.generated.ts'

/** One certificate as Node writes it: 72 characters to a line, no line break after the last. */
const PEM = /^-----BEGIN CERTIFICATE-----\n((?:[A-Za-z0-9+/]{72}\n)*[A-Za-z0-9+/=]{1,72})\n-----END CERTIFICATE-----$/

/**
 * The module for `certificates`, the list of the Node release `nodeVersion`. Throws on an entry that is not a PEM
 * certificate in the layout net/root-certificates.ts writes again.
 *
 * @param {readonly string[]} certificates
 * @param {string} nodeVersion
 * @returns {string}
 */
export function renderRootCertificates (certificates, nodeVersion) {
  const bodies = certificates.map((pem, index) => {
    const body = PEM.exec(pem)?.[1]
    if (body === undefined) throw new Error(`tls.rootCertificates[${index}] is not a PEM certificate in Node's layout; read it and teach the script`)
    return body.replace(/\n/g, '')
  })
  return [
    `// Generated: the base64 of the ${bodies.length} certificates \`tls.rootCertificates\` holds in Node ${nodeVersion}, in Node's order. Do not hand-edit:`,
    '// `node scripts/root-certificates.mjs` rewrites it from the Node that runs it, and `npm run check:root-certificates` fails',
    '// when it is stale. ./root-certificates.ts lays each one out as a PEM again.',
    '',
    `export const ROOT_CERTIFICATES_NODE_VERSION = '${nodeVersion}'`,
    '',
    'export const ROOT_CERTIFICATE_BODIES: readonly string[] = [',
    bodies.map((body) => `  '${body}'`).join(',\n'),
    ']',
    ''
  ].join('\n')
}

/** The release the committed file was written from, or undefined when it names none. */
export function writtenFor (source) {
  return /^export const ROOT_CERTIFICATES_NODE_VERSION = '([^']+)'$/m.exec(source)?.[1]
}

if (isInvokedDirectly(import.meta.url)) {
  const file = `${ROOT}${OUTPUT_PATH}`
  const fresh = renderRootCertificates(tls.rootCertificates, process.versions.node)
  if (process.argv[2] === '--check') {
    const committed = readFileSync(file, 'utf8')
    const version = writtenFor(committed)
    if (version !== process.versions.node) {
      console.log(`${OUTPUT_PATH} was written from Node ${String(version)}; this is Node ${process.versions.node}, so nothing is compared.`)
    } else if (committed !== fresh) {
      console.error(`${OUTPUT_PATH} is not the list of Node ${version}. Rewrite it with: node scripts/root-certificates.mjs`)
      process.exit(1)
    } else {
      console.log(`${OUTPUT_PATH} is the list of Node ${version}: ${tls.rootCertificates.length} certificates.`)
    }
  } else {
    writeFileSync(file, fresh)
    console.log(`Wrote ${OUTPUT_PATH}: ${tls.rootCertificates.length} certificates of Node ${process.versions.node}.`)
  }
}
