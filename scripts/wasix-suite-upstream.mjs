// Two older suites of C programs that the WASIX libc is also held to: musl's
// libc-test (functional and regression) and the Open POSIX Test Suite's
// conformance programs, for the parts of POSIX a host answers for. Each program
// is one test that passes by exiting 0. Neither is in this repository; the
// folder's layout says which it is. Left out: programs that load a library, and
// those that fill memory or descriptors until they run out, which here takes the machine with them.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyConfig } from './wasix-suite-directives.mjs'

const AREAS = /^(fork|_?exit|posix_spawn\w*|sig\w*|kill|killpg|raise|abort|sem_\w+|pthread_\w+|mmap|munmap|clock\w*|nanosleep|timer_\w+|time|times|sched_yield|difftime|gmtime|localtime|mktime|asctime|ctime|strftime)$/
const LOADS_A_LIBRARY = /dlopen|_dso|^tls_align|^tls_get_new/
const FILLS_UP = /t_memfill|t_vmfill|t_fdfill|RLIMIT_NOFILE/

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
    .filter(file => !LOADS_A_LIBRARY.test(file) && !FILLS_UP.test(readFileSync(join(root, 'src', group, file), 'utf8')))
    .map(file => program(`${group}/${file.slice(0, -2)}`, join(root, 'src', group), file,
      ['-D_GNU_SOURCE', `-I${common}`, ...support])))
}

function posix (root) {
  const interfaces = join(root, 'conformance', 'interfaces')
  return readdirSync(interfaces).filter(name => AREAS.test(name)).sort().flatMap(name => sources(join(interfaces, name))
    .filter(file => /^\d+-\d+\.c$/.test(file))
    .map(file => program(`${name}/${file.slice(0, -2)}`, join(interfaces, name), file,
      ['-D_GNU_SOURCE', `-I${join(root, 'include')}`, join(root, 'lib', 'common.c')])))
}

/** The programs of `root` where it is one of the two suites, else undefined. */
export function upstreamPrograms (root) {
  if (existsSync(join(root, 'src', 'functional'))) return libcTest(root)
  if (existsSync(join(root, 'conformance', 'interfaces'))) return posix(root)
}
