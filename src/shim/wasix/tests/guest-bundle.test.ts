// guest.generated.json is the guest's Worker script, bundled. This builds it and fails when the checked-in copy is stale:
// run with ORIVON_WRITE_WASIX_GUEST=1 to rewrite it after changing anything the guest imports.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { expect, it } from 'vitest'
import { buildGuest } from './support/guest-bundle.mjs'

// test:changed reads src/shim/wasix/ src/shim/wasi/

const GENERATED = fileURLToPath(new URL('../guest.generated.json', import.meta.url))

it('guest.generated.json is the current bundle of guest/entry.ts', async () => {
  const source = await buildGuest(esbuild)
  const fresh = `${JSON.stringify({ source })}\n`
  if (process.env.ORIVON_WRITE_WASIX_GUEST === '1') writeFileSync(GENERATED, fresh)
  expect(readFileSync(GENERATED, 'utf8'), 'stale: rerun with ORIVON_WRITE_WASIX_GUEST=1').toBe(fresh)
}, 30_000)
