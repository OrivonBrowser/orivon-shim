// Wasmer's own WASIX tests against this host, each one that `wasmer run` passes.
// Opt-in: the tests are not in this repository, and building them takes the
// WASIX toolchain, so this skips unless both folders are named and built:
//
//   export ORIVON_WASIX_TESTS=<a Wasmer checkout>/lib/wasix/tests/wasm_tests
//   export ORIVON_WASIX_SUITE_OUT=<any folder>
//   node scripts/wasix-suite.mjs --build --run wasmer
//   npx vitest run src/shim/wasix/tests/suite.test.ts

import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const TESTS = process.env.ORIVON_WASIX_TESTS
const OUT = process.env.ORIVON_WASIX_SUITE_OUT
const SCRIPT = fileURLToPath(new URL('../../../../scripts/wasix-suite.mjs', import.meta.url))
const ready = TESTS !== undefined && OUT !== undefined && existsSync(join(OUT, 'wasmer.json'))

describe.skipIf(!ready)("Wasmer's WASIX tests", () => {
  it('passes under this host every one Wasmer passes', async () => {
    const out = OUT as string
    await promisify(execFile)(process.execPath, [SCRIPT, '--out', out, '--run', 'host'], { maxBuffer: 1 << 26 })
    const read = (name: string): Record<string, { status: string }> => JSON.parse(readFileSync(join(out, name), 'utf8'))
    const host = read('host.json')
    const failed = Object.entries(read('wasmer.json')).filter(([id, r]) => r.status === 'pass' && host[id]?.status !== 'pass')
    expect(failed.map(([id]) => id)).toEqual([])
  }, 3_600_000)
})
