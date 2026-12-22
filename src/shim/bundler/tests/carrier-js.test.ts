// carrier.generated.js is carrier.ts as a module that imports nothing: what vite.js and webpack.js have each rewritten
// module import first, so that `$oc$` is there whatever else the bundle holds. Run with ORIVON_WRITE_PLUGIN_JS=1 to
// rewrite it after changing carrier.ts.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import { expect, it } from 'vitest'

// test:changed reads src/shim/async-context/

const SOURCE = fileURLToPath(new URL('../../async-context/carrier.ts', import.meta.url))
const GENERATED = fileURLToPath(new URL('../carrier.generated.js', import.meta.url))
const PRAGMA = 'the transformed code of every script of the realm names it; not enumerable, so no app lists it'
const HEADER = '// Generated from ../async-context/carrier.ts, which holds the comments, by tests/carrier-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.\n'

it('carrier.generated.js is carrier.ts with its types removed, and imports nothing', async () => {
  const { code } = await transform(readFileSync(SOURCE, 'utf8'), { loader: 'ts', format: 'esm' })
  expect(code).not.toMatch(/^import /m)
  // The comment the page globals guard reads, which esbuild does not keep.
  const fresh = HEADER + code.replace(/^( *)(Object\.defineProperty\(globalThis, "\$oc\$")/m, `$1// orivon:locked-global -- ${PRAGMA}\n$1$2`)
  if (process.env.ORIVON_WRITE_PLUGIN_JS === '1') writeFileSync(GENERATED, fresh)
  expect(readFileSync(GENERATED, 'utf8'), 'stale: rerun with ORIVON_WRITE_PLUGIN_JS=1').toBe(fresh)
})
