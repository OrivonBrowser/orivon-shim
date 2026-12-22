import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import nodeTest from '../index.js'
import { parseSnapshotFile } from '../snapshot-file.js'
import { recordedScenarios, snapshotScenarios } from './support/snapshot-scenarios.js'
import { runPhases } from './support/snapshot-run.js'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const nodeLog = (name: string): unknown => JSON.parse(readFileSync(join(fixtures, `snapshot-${name}.json`), 'utf8')) as unknown

/**
 * Every phase of every scenario, run on the shim's harness over its `fs`, leaves the files and logs Node 24.11.1 left for it
 * (fixtures/snapshot-<name>.json, recorded by support/record-snapshot.mjs), and the same tests pass and fail.
 */
describe('snapshots held to Node', () => {
  for (const name of Object.keys(snapshotScenarios)) {
    it(name, async () => {
      expect(await runPhases(snapshotScenarios[name] as never)).toEqual(nodeLog(name))
    })
  }
})

describe('the snapshot member of node:test', () => {
  it('is a getter that answers one null-prototype object with the two functions, between mock and assert', () => {
    const descriptor = Object.getOwnPropertyDescriptor(nodeTest, 'snapshot') as PropertyDescriptor
    expect(typeof descriptor.get).toBe('function')
    expect(descriptor.enumerable).toBe(true)
    expect(descriptor.configurable).toBe(true)
    const { snapshot } = nodeTest as unknown as { snapshot: Record<string, unknown> }
    expect(Object.getPrototypeOf(snapshot)).toBeNull()
    expect(Object.keys(snapshot)).toEqual(['setDefaultSnapshotSerializers', 'setResolveSnapshotPath'])
    expect((nodeTest as unknown as { snapshot: unknown }).snapshot).toBe(snapshot)
    const keys = Object.keys(nodeTest)
    expect(keys.slice(keys.indexOf('mock'))).toEqual(['mock', 'snapshot', 'assert'])
  })

  it('writes when process.execArgv holds the flag as the run starts, as node does for --test-update-snapshots', async () => {
    const flags = process.execArgv.slice()
    process.execArgv.push('--test-update-snapshots')
    try {
      const [phase] = await runPhases([{ declare: ({ test }) => { test('flagged', (t: any) => { t.assert.snapshot({ n: 1 }) }) } }])
      expect(phase?.files).toEqual({ 'suite.mjs.snapshot': 'exports[`flagged 1`] = `\n{\n  "n": 1\n}\n`;\n' })
    } finally {
      process.execArgv.splice(0, process.execArgv.length, ...flags)
    }
  })

  it('compares, and writes nothing, when no flag is there', async () => {
    const [phase] = await runPhases([{ declare: ({ test, attempt }) => { test('unflagged', (t: any) => { attempt('read', () => t.assert.snapshot({ n: 1 })) }) } }])
    expect(phase?.files).toEqual({})
    expect(phase?.log).toEqual([['read', expect.objectContaining({ threw: expect.objectContaining({ code: 'ERR_INVALID_STATE' }) })]])
  })
})

describe('parseSnapshotFile', () => {
  it('reads what Node writes, with escapes undone', () => {
    expect(parseSnapshotFile('exports[`a \\`b\\` \\${c} 1`] = `\n"x\\\\ny"\n`;\n\nexports[`d 1`] = `\n1\n`;\n')).toEqual({ 'a `b` ${c} 1': '\n"x\\ny"\n', 'd 1': '\n1\n' })
  })

  it('takes single and double quotes, comments, a missing last semicolon and the last of two assignments', () => {
    expect(parseSnapshotFile('// c\nexports[\'a\'] = "1"; /* x */ exports["a"] = \'2\'\nexports[`b`] = `3`')).toEqual({ a: '2', b: '3' })
  })

  it('has no keys that reach the prototype', () => {
    const parsed = parseSnapshotFile('exports[`__proto__`] = `x`;') as Record<string, string>
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    expect(Object.keys(parsed)).toEqual(['__proto__'])
  })

  it('answers undefined for a file that replaces exports, as Node reports it malformed', () => {
    expect(parseSnapshotFile('exports = 5;')).toBeUndefined()
    expect(parseSnapshotFile('exports = null;\nexports[`a`] = `b`;')).toBeUndefined()
  })

  it('refuses code, naming where', () => {
    expect(() => parseSnapshotFile('const a = 1;')).toThrow(SyntaxError)
    expect(() => parseSnapshotFile('exports[`a`] = b;')).toThrow('A snapshot file holds only text in quotes, not code (1:16)')
    expect(() => parseSnapshotFile('exports[`a`] = `x` + `y`;')).toThrow('Unexpected token (1:20)')
    expect(() => parseSnapshotFile('exports[`${a}`] = `x`;')).toThrow('A snapshot file holds only text, not template expressions (1:10)')
    expect(() => parseSnapshotFile('exports[`a`] = `x`; exports[`b`] = `y\n')).toThrow('Invalid or unexpected token')
    expect(() => parseSnapshotFile('exports[\'a\n\'] = `x`;')).toThrow('Invalid or unexpected token (1:11)')
    expect(() => parseSnapshotFile('exports[`a`] = `\\u{110000}`;')).toThrow('Invalid Unicode escape sequence')
    expect(() => parseSnapshotFile('exports[`a`] = `\\x4`;')).toThrow('Invalid hexadecimal escape sequence')
    expect(() => parseSnapshotFile('exports[`a`] = `\\1`;')).toThrow('Octal escape sequences are not allowed in template strings')
  })

  it('takes a backslash before a line end as a continuation', () => {
    expect(parseSnapshotFile('exports[`a`] = `x\\\ny\\\r\nz`;')).toEqual({ a: 'xyz' })
  })
})

describe('what the shim reads differently on purpose', () => {
  it('refuses the script forms Node runs, as a syntax error behind the read error', async () => {
    const node = nodeLog('script-snapshot-file') as Array<{ log: Array<[string, unknown]> }>
    // Node ran all three: a variable, a template with an expression, a concatenation.
    expect(node.map((phase) => phase.log)).toEqual([[['read', { ok: true }]], [['read', { ok: true }]], [['read', { ok: true }]]])
    const shim = await runPhases(recordedScenarios['script-snapshot-file'] as never)
    for (const phase of shim) {
      const [label, result] = (phase.log as Array<[string, { threw: { code: string, cause: { name: string }, message: string } }]>)[0] as [string, { threw: { code: string, cause: { name: string }, message: string } }]
      expect(label).toBe('read')
      expect(result.threw.code).toBe('ERR_INVALID_STATE')
      expect(result.threw.message).toBe("Invalid state: Cannot read snapshot file '<dir>/suite.mjs.snapshot.'")
      expect(result.threw.cause.name).toBe('SyntaxError')
    }
  })
})
