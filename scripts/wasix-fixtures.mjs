#!/usr/bin/env node
// Compiles the WASIX test programs: src/shim/wasix/tests/fixtures/<name>.c (or <name>.cpp, C++ built by the compiler's
// `++` twin) to <name>.generated.json beside it, which
// holds the deflated module in base64 and the hash of the source it was built from, so the tests need no toolchain.
// The first line of a source says which builds it needs: `// builds: exceptions asyncify` (the default is exceptions).
// A second line `// link: <flags>` adds to the link, such as -lffi.
// The asyncify build is the one with `fork`; wasixcc is found on PATH, or named by WASIXCC. `dynamic` is a program that
// loads libraries, `shared:<name>` a library of it, compiled from the same source with -DLIB_<name>, and `needs:<name>` a
// program linked with that library as `<name>.so`, compiled with -DNEEDS_<name> (name the library's build before it).
// `forkpic` is a program with both libraries and fork, `forkpic-shared:<name>` a library of it.
// A comment `/* wat <name>`, a module in WebAssembly's text form and `*/` give the source `static const unsigned char <name>[]`,
// the module's bytes, made by the wasm-as of WASIXCC_BINARYEN_LOCATION: what a program that writes code would have written.
// `published` is `exceptions` built with the WASIX C library as released, whose sysroots WASIXCC_PUBLISHED_SYSROOT_PREFIX names.
//
// The committed modules are built with Orivon's C library, not with a stock WASIX one: the `orivon-wasix` archive attached to
// this package's releases, 0.1.1 or later: with 0.1.0 a program with threads can be given the same memory twice. With K the folder
// it unpacks to, and `$K/bin/orivon-setup` run once:
//
//   export WASIXCC=$K/toolchain/bin/wasixcc WASIXCC_SYSROOT_PREFIX=$K/sysroots
//   export WASIXCC_LLVM_LOCATION=$K/toolchain/llvm WASIXCC_BINARYEN_LOCATION=$K/toolchain/binaryen
//   node scripts/wasix-fixtures.mjs <name> [<name>...]

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    const cpp = existsSync(join(folder, `${name}.cpp`))
    const file = join(folder, `${name}.${cpp ? 'cpp' : 'c'}`)
    const source = readFileSync(file)
    const first = source.toString().split('\n', 1)[0]
    const builds = /^\/\/ builds:(.*)$/.exec(first)?.[1]?.trim().split(/\s+/) ?? ['exceptions']
    const linked = /^\/\/ link:(.*)$/m.exec(source.toString().split('\n', 2).join('\n'))?.[1]?.trim().split(/\s+/) ?? []
    const modules = {}
    const written = [...source.toString().matchAll(/^\/\* wat (\w+)\n(.*?)\*\/$/gms)].map(([, called, wat]) => {
      const [text, binary] = [join(scratch, `${called}.wat`), join(scratch, `${called}.made`)]
      writeFileSync(text, wat)
      // Imports are written each with its module's name: no engine reads the shorter form yet.
      execFileSync(join(process.env.WASIXCC_BINARYEN_LOCATION ?? '', 'bin/wasm-as'), ['-all', '--disable-compact-imports', text, '-o', binary], { stdio: ['ignore', 'inherit', 'inherit'] })
      return `static const unsigned char ${called}[] = {${[...readFileSync(binary)].join()}};\n`
    })
    const header = join(scratch, `${name}-modules.h`)
    writeFileSync(header, written.join(''))
    for (const build of builds) {
      const library = /^(?:forkpic-)?shared:(\w+)$/.exec(build)?.[1]
      const forkpic = build.startsWith('forkpic')
      const needed = /^needs:(\w+)$/.exec(build)?.[1]
      const published = build === 'published' ? process.env.WASIXCC_PUBLISHED_SYSROOT_PREFIX : undefined
      if (build === 'published' && published === undefined) throw new Error(`${name}.c asks for the published library: name its sysroots in WASIXCC_PUBLISHED_SYSROOT_PREFIX`)
      if (build !== 'published' && build !== 'exceptions' && build !== 'asyncify' && build !== 'dynamic' && build !== 'forkpic' && library === undefined && needed === undefined) throw new Error(`${name}.c asks for the unknown build ${build}`)
      const out = join(scratch, `${name}-${library ?? build}.wasm`)
      if (needed !== undefined) copyFileSync(join(scratch, `${name}-${needed}.wasm`), join(scratch, `${needed}.so`))
      const extra = library !== undefined ? ['-shared', `-DLIB_${library}`] : build === 'dynamic' || build === 'forkpic' ? ['-Wl,-pie'] : needed !== undefined ? ['-Wl,-pie', `-DNEEDS_${needed}`, join(scratch, `${needed}.so`)] : []
      execFileSync(cpp ? compiler.replace(/wasixcc$/, 'wasix++') : compiler, ['-Oz', '-s', `-ffile-prefix-map=${folder}=`, ...(written.length === 0 ? [] : ['-include', header]), ...extra, file, '-o', out, ...linked], {
        stdio: ['ignore', 'inherit', 'inherit'],
        env: {
          ...process.env,
          ...(published === undefined ? {} : { WASIXCC_SYSROOT_PREFIX: published }),
          // Whatever the shell sets, each build takes the library it is named for.
          WASIXCC_PIC: build === 'dynamic' || forkpic || library !== undefined || needed !== undefined ? 'yes' : 'no',
          WASIXCC_WASM_EXCEPTIONS: build === 'asyncify' ? 'no' : 'yes',
          ...(build === 'asyncify' ? { WASIXCC_RUN_WASM_OPT: 'yes' } : {})
        }
      })
      modules[build] = deflateRawSync(readFileSync(out), { level: 9 }).toString('base64')
    }
    writeFileSync(join(folder, `${name}.generated.json`), `${JSON.stringify({ source: createHash('sha256').update(source).digest('hex'), ...modules })}\n`)
    process.stdout.write(`${name}: ${builds.join(', ')}\n`)
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
