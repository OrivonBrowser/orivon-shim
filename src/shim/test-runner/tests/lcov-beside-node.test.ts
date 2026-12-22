// The `lcov` reporter of `node:test/reporters`, fed the same events as Node 24.11.1's own and held to its bytes.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import shim from '../reporters/index.js'

const node = createRequire(import.meta.url)('node:test/reporters') as typeof import('node:test/reporters')

const file = {
  path: '/w/a/b.js',
  functions: [{ name: 'f', line: 3, count: 1 }, { line: 9, count: 0 }, { name: '', line: 2, count: 4 }],
  totalFunctionCount: 3,
  coveredFunctionCount: 2,
  branches: [{ line: 4, count: 0 }, { line: 5, count: 2 }],
  totalBranchCount: 2,
  coveredBranchCount: 1,
  lines: [{ line: 9, count: 0 }, { line: 1, count: 3 }],
  coveredLineCount: 1,
  totalLineCount: 2
}
const events = [
  { type: 'test:pass', data: {} },
  { type: 'test:coverage', data: { summary: { workingDirectory: '/w', files: [file, { ...file, path: '/out/x.js' }] } } }
]

/* eslint-disable @typescript-eslint/no-explicit-any */
async function written (reporter: any, given: unknown[]): Promise<unknown[]> {
  let out = ''
  reporter.on('data', (chunk: unknown) => { out += String(chunk) })
  const ended = new Promise((resolve, reject) => { reporter.on('end', resolve); reporter.on('error', reject) })
  for (const event of given) reporter.write(event)
  reporter.end()
  await ended
  return [reporter.constructor.name, reporter.writableObjectMode, reporter.readableObjectMode, out]
}

describe('lcov', () => {
  // Node writes the host's path separator.
  it.skipIf(process.platform === 'win32')('writes what Node writes, called with or without new', async () => {
    const lcov = (module: any): any[] => [module.lcov(), new module.lcov()] // eslint-disable-line new-cap
    for (const [index, reporter] of lcov(node).entries()) {
      expect(await written(lcov(shim)[index], events)).toEqual(await written(reporter, events))
    }
  })

  it('fails on a file summary with nothing in it, as Node does, and its function reads as Node\'s', async () => {
    const broken = [{ type: 'test:coverage', data: { summary: { workingDirectory: '/w', files: [{ path: '/w/q' }] } } }]
    const failure = async (module: any): Promise<unknown> => await written(module.lcov(), broken).catch((error: Error) => [error.name, error.message])
    expect(await failure(shim)).toEqual(await failure(node))
    const shape = (module: any): unknown[] => [module.lcov.name, module.lcov.length, typeof Object.getOwnPropertyDescriptor(module, 'lcov')?.value]
    expect(shape(shim)).toEqual(shape(node))
  })
})
