// Generated (A287): a named export per Node `fs` member this shim does
// not export itself, each throwing the refusal this module's own default export already
// throws for the same name -- so a bundler's CommonJS require() interop, which hands the
// ESM namespace rather than the default, still names the gap instead of `undefined`. An
// explicit export in fs.js shadows one of these, so a member this shim later
// builds drops its stand-in on the next regeneration. Do not hand-edit -- regenerate with
// ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/generated-refusals.test.ts

import { refusingExport } from '../../generated-refusal.js'
import { otherFsMember } from '../fs.js'

const classify = otherFsMember

export const FileReadStream = refusingExport('FileReadStream', classify)
export const FileWriteStream = refusingExport('FileWriteStream', classify)
export const ReadStream = refusingExport('ReadStream', classify)
export const Utf8Stream = refusingExport('Utf8Stream', classify)
export const WriteStream = refusingExport('WriteStream', classify)
export const cpSync = refusingExport('cpSync', classify)
export const glob = refusingExport('glob', classify)
export const globSync = refusingExport('globSync', classify)
export const openAsBlob = refusingExport('openAsBlob', classify)
export const readv = refusingExport('readv', classify)
export const readvSync = refusingExport('readvSync', classify)
export const unwatchFile = refusingExport('unwatchFile', classify)
export const watchFile = refusingExport('watchFile', classify)

/**
 * Node `fs` members this file has no stand-in for: real Node exposes each
 * as DATA, not a function, and a throwing stand-in would misreport its own type (A169).
 * Checked by the freshness test above, so a member that changes shape is still seen.
 */
export const DATA_GAPS: readonly string[] = []
