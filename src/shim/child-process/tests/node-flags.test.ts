// The flags `node` knows, held beside the tables of the `node` that runs the test.

import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { NODE_IDENTITY } from '../../node-identity.js'
import { parseNodeArguments, parseNodeOptions } from '../node-arguments.js'

const ask = 'const { getCLIOptionsInfo } = require("internal/options"); const info = (getCLIOptionsInfo ?? process.binding("options").getCLIOptionsInfo)(); console.log(JSON.stringify([...info.options].map(([name, option]) => [name, option.type])))'
const options = (JSON.parse(execFileSync(process.execPath, ['--expose-internals', '--no-warnings', '-e', ask], { encoding: 'utf8' })) as Array<[string, number]>).filter(([name]) => name.startsWith('--'))

describe('node\'s flags', () => {
  it('takes the next argument as the value of every flag Node does, so no value is run as the script', () => {
    // 1 is V8's, which reads a value after `=` only; --stack-trace-limit is V8's too.
    const takes = options.filter(([name, type]) => type >= 3 && name !== '--stack-trace-limit').map(([name]) => name)
    expect(takes.length).toBeGreaterThan(60)
    const wrong = takes.filter((flag) => {
      const read = parseNodeArguments([flag, flag === '--input-type' ? 'commonjs' : 'v', 'x.js'])
      return read.refusal === undefined && read.script !== 'x.js' && read.source === undefined
    })
    expect(wrong).toEqual([])
  })

  // V8's options differ by system and processor.
  it.skipIf(process.platform === 'darwin')('knows every other option Node lists, and V8\'s', () => {
    const v8 = [...execFileSync(process.execPath, ['--v8-options'], { encoding: 'utf8', maxBuffer: 1 << 24 }).matchAll(/^ {2}--([a-z0-9_-]+)[^\n]*\n {8}type: (?:maybe_)?bool/gm)].map((m) => `--${m[1] as string}`)
    const refused = new Set(['--run', '--test', '--help', '--v8-options', '--completion-bash', '--prof-process', '--build-snapshot', '--debug', '--debug-brk'])
    const switches = [...options.filter(([name, type]) => type < 3 && type !== 1).map(([name]) => name), ...v8].filter((name) => !refused.has(name) && !name.startsWith('['))
    expect(switches.filter((flag) => parseNodeArguments([flag, 'x.js']).refusal !== undefined)).toEqual([])
  })

  it('allows in NODE_OPTIONS what Node allows', () => {
    const value = new Map([['--input-type', 'commonjs']])
    const wrong = NODE_IDENTITY.allowedNodeEnvironmentFlags.filter((flag) => !flag.startsWith('--no-') && parseNodeOptions(`${flag} ${value.get(flag) ?? '1'}`).refusal?.message.includes('not allowed') === true)
    expect(wrong).toEqual([])
  })
})
