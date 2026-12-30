// What vite.js and webpack.js hand a bundler for one module: the carrier loaded first, a map that leads each column
// back to the module's own, and, for a text they cannot read, a warning that names the file and the text as it was.

import { expect, it } from 'vitest'
import { carryMapped } from '../carry-mapped.js'
import orivonShimLoader from '../webpack.js'
import { orivonShim } from '../vite.js'

// test:changed reads src/shim/bundler/

it('loads the carrier first, after a script\'s directives, and moves no line', () => {
  const module = 'export const f = async () => { await 1 }\n'
  const script = "'use strict'\nmodule.exports = async () => { await 1 }\n"
  expect(carryMapped(module, { carrier: 'c', scripts: 'require' })!.code.startsWith('import "c";export const f')).toBe(true)
  const made = carryMapped(script, { carrier: 'c', scripts: 'require' })!
  expect(made.code.split('\n')[0]).toBe("'use strict';require(\"c\");")
  expect(made.code.split('\n')).toHaveLength(script.split('\n').length)
  expect(made.mappings.split(';')).toHaveLength(script.split('\n').length)
  expect(carryMapped('export const a = 1', { carrier: 'c' })).toBeUndefined()
})

it('names a file it cannot read, and leaves it as written', () => {
  const text = 'async function ('
  const warnings: string[] = []
  let answer: unknown
  Reflect.apply(orivonShimLoader, { resourcePath: '/site/broken.js', emitWarning: (error: Error) => warnings.push(error.message), callback: (_error: unknown, code: unknown) => { answer = code } }, [text])
  expect(answer).toBe(text)
  const plugin = orivonShim().find(({ name }) => name === 'orivon-shim-context') as unknown as { transform: (this: object, code: string, id: string) => unknown }
  expect(Reflect.apply(plugin.transform, { warn: (message: string) => warnings.push(message) }, [text, '/site/other.js'])).toBeNull()
  expect(warnings).toEqual([expect.stringContaining('/site/broken.js'), expect.stringContaining('/site/other.js')])
})

it('names a function it leaves as written', () => {
  const text = 'export const a = 1\nexport const f = async () => { await using b = a; await 0 }\n'
  const warnings: string[] = []
  Reflect.apply(orivonShimLoader, { resourcePath: '/site/a.js', emitWarning: (error: Error) => warnings.push(error.message), callback: () => {} }, [text])
  const plugin = orivonShim().find(({ name }) => name === 'orivon-shim-context') as unknown as { transform: (this: object, code: string, id: string) => unknown }
  Reflect.apply(plugin.transform, { warn: (message: string) => warnings.push(message) }, [text, '/site/b.js'])
  expect(warnings).toEqual([expect.stringMatching(/\/site\/a\.js.*line 2 holds an `await using`/s), expect.stringMatching(/\/site\/b\.js.*line 2 holds an `await using`/s)])
})
