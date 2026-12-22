// `NODE_EXTRA_CA_CERTS`: a file of the app's holding roots that are trusted beside the bundled ones. Read once, at the
// first TLS use, so a program that sets the variable before it connects is heard (a page starts with no environment).
// As Node 24.11.1, a file that is missing, refused or has a broken certificate block is warned about once, and one that
// holds no certificate (or is a folder) is passed over without a word.

import { toConfinedPath } from '../fs/paths.js'
import { getOrivon } from '../orivon-global.js'
import { certificatesIn, pemOf } from './tls-pem.js'

type ReadFileSync = (path: string) => Uint8Array | string

let extra: readonly string[] | undefined

/** OpenSSL's words for what the system refused; anything else, a folder among it, Node says nothing about. */
const SYSTEM_REASONS: Readonly<Record<string, string>> = {
  ENOENT: 'error:80000002:system library::No such file or directory',
  EACCES: 'error:8000000D:system library::Permission denied'
}

function warn (path: string, reason: string): void {
  console.error(`Warning: Ignoring extra certs from \`${path}\`, load failed: ${reason}`)
}

/** The app's own `fs.readFileSync` when its bundle has one (../fs/fs.ts), else the browser's. */
function read (path: string): Uint8Array | string {
  const fs = (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.process.fs')] as { readFileSync: ReadFileSync } | undefined
  return fs !== undefined ? fs.readFileSync(path) : getOrivon().fs.readFileSync(toConfinedPath(path, 'open'))
}

function load (): readonly string[] {
  // In two steps: a preload build's define turns the one chain into a plain read.
  const host = globalThis.process
  const env = host?.env
  const path = env?.NODE_EXTRA_CA_CERTS
  if (path === undefined || path === '') return []
  let text: string
  try {
    const content = read(path)
    text = typeof content === 'string' ? content : new TextDecoder().decode(content)
  } catch (error) {
    const { code, platformCode } = error as { code?: string, platformCode?: string }
    const reason = SYSTEM_REASONS[platformCode ?? code ?? '']
    if (reason !== undefined) warn(path, reason)
    return []
  }
  try {
    return certificatesIn(text).map(pemOf)
  } catch (error) {
    warn(path, (error as Error).message)
    return []
  }
}

/** The extra roots, in the file's order; empty without the variable. */
export function extraCACertificates (): readonly string[] {
  return (extra ??= Object.freeze(load()))
}
