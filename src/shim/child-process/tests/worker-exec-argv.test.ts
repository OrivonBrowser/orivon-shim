// `execArgv` of a worker_threads Worker: the cases measured in Node 24.11.1, and every flag name held to that Node's own
// `Worker` where the Node that runs the tests is the same one.

import { execFileSync } from 'node:child_process'
import { Worker as NodeWorker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { nodeVersion } from '../../node-builtin-exports.generated.json'
import { BOOLEAN_FLAGS, NEGATABLE_FLAGS, SHORT_BOOLEAN_FLAGS, SHORT_VALUE_FLAGS, VALUE_FLAGS, checkExecArgv, execArgvProblems } from '../worker-exec-argv.js'

describe('execArgv', () => {
  it('accepts the flags Node accepts and keeps no effect of any', () => {
    for (const accepted of [[], ['--no-warnings'], ['--require=./x.js'], ['-r', './x.js'], ['--experimental-vm-modules'], ['--no_warnings'], ['--no-warnings=1'], ['--trace-warnings', '--no-deprecation'], ['-'], ['foo', '--nope'], ['--', '--nope'], [''], [5], ['-p'], ['--inspect=0'], ['--no-inspect'], ['--input-type=module'], ['--conditions', 'x'], ['--warnings'], ['--env-file=x']]) {
      expect(execArgvProblems(accepted as string[])).toEqual([])
    }
  })

  it('names every flag that is not Node\'s, or that a thread cannot take, in the order given', () => {
    expect(execArgvProblems(['--nope', '--nada'])).toEqual(['--nope', '--nada'])
    for (const flag of ['--max-old-space-size=64', '--stack-size=100', '--expose-gc', '--title=abc', '--version', '--help', '--v8-options', '--NO-warnings', '--max_old_space_size=64', '--use-strict', '-x', '--no-', '---x', '--=x', '--no-nothing']) {
      expect(execArgvProblems([flag])).toEqual([flag])
    }
    expect(execArgvProblems(['--nope=1', 'positional', '--bad'])).toEqual(['--nope=1'])
  })

  it('reports a flag that is missing its argument, and a bad negation, in place of the unknown flags beside them', () => {
    expect(execArgvProblems(['--nope', '--require'])).toEqual(['--require requires an argument'])
    expect(execArgvProblems(['--require', '-x'])).toEqual(['--require requires an argument'])
    expect(execArgvProblems(['-r'])).toEqual(['-r requires an argument'])
    expect(execArgvProblems(['--watch'])).toEqual(['--watch requires specifying a file'])
    expect(execArgvProblems(['--watch', 'file.js'])).toEqual([])
    expect(execArgvProblems(['--no-require'])).toEqual(['--no-require is an invalid negation because it is not a boolean option'])
    expect(execArgvProblems(['--no-inspect=x'])).toEqual(['--no-inspect=x is an invalid negation because it is not a boolean option'])
    expect(execArgvProblems(['--nope', '--require', '--watch'])).toEqual(['--require requires an argument', '--watch requires specifying a file'])
  })

  it('throws Node\'s coded error from new Worker\'s check', () => {
    expect(() => checkExecArgv(['--nope-flag'])).toThrow(expect.objectContaining({ name: 'Error', code: 'ERR_WORKER_INVALID_EXEC_ARGV', message: 'Initiated Worker with invalid execArgv flags: --nope-flag' }))
    expect(() => checkExecArgv(['--no-warnings'])).not.toThrow()
  })
})

/** Every name Node's option parser can be asked about: its help, the flags a NODE_OPTIONS holds, and what the table lists. */
function candidateNames (): string[] {
  const names = new Set<string>([...process.allowedNodeEnvironmentFlags].map(String))
  for (const line of execFileSync(process.execPath, ['--help'], { encoding: 'utf8' }).split('\n')) {
    const listed = /^ {2}((?:-\w, )?--?[\w][\w-]*(?:, --?[\w][\w-]*)*)/.exec(line)
    for (const token of (listed?.[1] ?? '').split(', ')) names.add(token.replace(/=.*$/, ''))
  }
  for (const flag of [...BOOLEAN_FLAGS, ...NEGATABLE_FLAGS, ...VALUE_FLAGS]) { names.add(`--${flag}`); names.add(`--no-${flag}`) }
  for (const flag of [...SHORT_BOOLEAN_FLAGS, ...SHORT_VALUE_FLAGS]) names.add(flag)
  return [...names].filter((name) => name.startsWith('-') && name !== '-' && name !== '--').sort()
}

/** Flags that act as soon as a thread starts (an inspector port, a profile file, a watcher): not constructed against Node here. */
const ACTS_ON_START = /^--(no-)?(inspect|cpu-prof|heap-prof|build-snapshot|prof-process|redirect-warnings|report-on-signal|diagnostic-dir|watch|interactive)|^-[ipce]$/

/** What Node's constructor says of `execArgv`, without the part of the message that is the same for every flag. */
function nodeVerdict (execArgv: string[]): string | undefined {
  try {
    const worker = new NodeWorker('', { eval: true, execArgv })
    worker.on('error', () => {})
    void worker.terminate()
    return undefined
  } catch (error) {
    return (error as Error).message.replace('Initiated Worker with invalid execArgv flags: ', '')
  }
}

/** Node checks what a flag's value says (`--input-type=bogus`, `--cpu-prof-dir` without `--cpu-prof`); this table never reads one. */
const VALUE_CHECK = /must be|requires specifying|invalid value|destination can be|greater than/

describe.skipIf(process.versions.node !== nodeVersion)(`every flag name, against the Node ${nodeVersion} that runs the tests`, () => {
  it('is accepted or refused as Node\'s own Worker does, bare and with a value', () => {
    const disagreements: string[] = []
    for (const name of candidateNames()) {
      if (ACTS_ON_START.test(name)) continue
      for (const form of name.startsWith('--') ? [[name], [`${name}=x`]] : [[name]]) {
        const node = nodeVerdict(form)
        if (node !== undefined && VALUE_CHECK.test(node) && !/requires an argument/.test(node)) continue
        const shim = execArgvProblems(form).join(', ')
        if ((node ?? '') !== shim) disagreements.push(`${JSON.stringify(form)}: Node ${JSON.stringify(node ?? 'accepts')}, here ${JSON.stringify(shim === '' ? 'accepts' : shim)}`)
      }
    }
    expect(disagreements).toEqual([])
  }, 120_000)
})
