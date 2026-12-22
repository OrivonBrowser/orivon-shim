// Run under Node by module-hooks.test.ts: whether a named import of a built-in follows a patch of its default object before
// and after `syncBuiltinESMExports()`, printed as JSON.

import fs, * as ns from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const original = fs.readFileSync
const patched = () => 'patched'
fs.readFileSync = patched
const before = ns.readFileSync === original
syncBuiltinESMExports()
console.log(JSON.stringify({ before, after: ns.readFileSync === patched }))
