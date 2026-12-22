// Two older suites of C programs that the WASIX libc is also held to: musl's
// libc-test (functional and regression) and the Open POSIX Test Suite's
// conformance programs, for the parts of POSIX a host answers for. Each program
// is one test that passes by exiting 0. Neither is in this repository; the
// folder's layout says which it is. Left out: programs that fill memory or
// descriptors until they run out, which here takes the machine with them, and
// libc-test's math and api folders, which call nothing a host answers.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyConfig } from './wasix-suite-directives.mjs'

const FILLS_UP = /t_memfill|t_vmfill|t_fdfill|RLIMIT_NOFILE/
/** libc-test's programs that need a library beside them: its source, and whether they are linked against it. */
const LIBRARIES = {
  dlopen: ['dlopen_dso', false],
  tls_align: ['tls_align_dso', true],
  tls_align_dlopen: ['tls_align_dso', false],
  tls_init: ['tls_init_dso', true],
  tls_init_dlopen: ['tls_init_dso', false],
  'tls_get_new-dtv': ['tls_get_new-dtv_dso', false]
}

function program (test, folder, file, args) {
  return {
    id: `${test}/default`,
    test,
    folder,
    source: { kind: 'upstream', file, args },
    configs: [emptyConfig()],
    // These suites fork, which the build with exceptions cannot.
    buildEnv: { WASIXCC_WASM_EXCEPTIONS: 'no' }
  }
}

const sources = folder => readdirSync(folder).filter(f => f.endsWith('.c')).sort()

function libcTest (root) {
  const common = join(root, 'src', 'common')
  const support = sources(common).filter(f => f !== 'runtest.c').map(f => join(common, f))
  return ['functional', 'regression'].flatMap(group => sources(join(root, 'src', group))
    .filter(file => !file.endsWith('_dso.c') && !FILLS_UP.test(readFileSync(join(root, 'src', group, file), 'utf8')))
    .map(file => {
      const made = program(`${group}/${file.slice(0, -2)}`, join(root, 'src', group), file, ['-D_GNU_SOURCE', `-I${common}`, ...support])
      const library = Object.hasOwn(LIBRARIES, file.slice(0, -2)) ? LIBRARIES[file.slice(0, -2)] : undefined
      if (library === undefined) return made
      const [name, linked] = library
      // Beside the program, where `argv[0]` leads, and where the tests that open it by the path in their sources look.
      made.source.library = { file: `${name}.c`, at: [`${name}.so`, `src/${group}/${name}.so`], linked }
      return made
    }))
}

function posix (root) {
  const interfaces = join(root, 'conformance', 'interfaces')
  return readdirSync(interfaces, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort().flatMap(name => sources(join(interfaces, name))
    .filter(file => /^\d+-\d+\.c$/.test(file))
    .map(file => program(`${name}/${file.slice(0, -2)}`, join(interfaces, name), file,
      ['-D_GNU_SOURCE', `-I${join(root, 'include')}`, join(root, 'lib', 'common.c')])))
}

/** The programs of `root` where it is one of the two suites, else undefined. */
export function upstreamPrograms (root) {
  if (existsSync(join(root, 'src', 'functional'))) return libcTest(root)
  if (existsSync(join(root, 'conformance', 'interfaces'))) return posix(root)
}
