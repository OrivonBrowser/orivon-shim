#!/usr/bin/env node
// Compiles the WASIX test programs: src/shim/wasix/tests/fixtures/<name>.c to <name>.generated.json beside it, which
// holds the deflated module in base64 and the hash of the source it was built from, so the tests need no toolchain.
// The first line of a source says which builds it needs: `// builds: exceptions asyncify` (the default is exceptions).
// The asyncify build is the one with `fork`; wasixcc is found on PATH, or named by WASIXCC. `dynamic` is a program that
// loads libraries, and `shared:<name>` a library of it, compiled from the same source with -DLIB_<name>.
//
//   node scripts/wasix-fixtures.mjs <name> [<name>...]

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const folder = fileURLToPath(new URL('../src/shim/wasix/tests/fixtures/', import.meta.url))
const compiler = process.env.WASIXCC ?? 'wasixcc'
const names = process.argv.slice(2)
if (names.length === 0) {
  process.stderr.write('usage: wasix-fixtures.mjs <name> [<name>...]\n')
  process.exit(64)
}

const scratch = mkdtempSync(join(tmpdir(), 'orivon-wasix-fixtures-'))
try {
  for (const name of names) {
    const source = readFileSync(join(folder, `${name}.c`))
    const first = source.toString().split('\n', 1)[0]
    const builds = /^\/\/ builds:(.*)$/.exec(first)?.[1]?.trim().split(/\s+/) ?? ['exceptions']
    const modules = {}
    for (const build of builds) {
      const library = /^shared:(\w+)$/.exec(build)?.[1]
      if (build !== 'exceptions' && build !== 'asyncify' && build !== 'dynamic' && library === undefined) throw new Error(`${name}.c asks for the unknown build ${build}`)
      const out = join(scratch, `${name}-${library ?? build}.wasm`)
      const extra = library !== undefined ? ['-shared', `-DLIB_${library}`] : build === 'dynamic' ? ['-Wl,-pie'] : []
      execFileSync(compiler, ['-Oz', '-s', ...extra, join(folder, `${name}.c`), '-o', out], {
        stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...process.env, ...(build === 'asyncify' ? { WASIXCC_WASM_EXCEPTIONS: 'no' } : {}), ...(build === 'dynamic' || library !== undefined ? { WASIXCC_PIC: '1' } : {}) }
      })
      modules[build] = deflateRawSync(readFileSync(out), { level: 9 }).toString('base64')
    }
    writeFileSync(join(folder, `${name}.generated.json`), `${JSON.stringify({ source: createHash('sha256').update(source).digest('hex'), ...modules })}\n`)
    process.stdout.write(`${name}: ${builds.join(', ')}\n`)
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
