// Module.wrap and Module.wrapper, held to Node's own beside them: the text a file is wrapped in, and that a file goes
// through the wrapper once an app has replaced it. Node keeps a flag that a replacement happened for the rest of the
// process, and so does the shim, so this is its own test file: the scenarios here are not run beside any other.

import { describe, expect, it } from 'vitest'
import { moduleSides, patched } from '../../tests/support/module-sides.js'

const { compare } = moduleSides()

describe('Module.wrap and Module.wrapper', () => {
  it('wrap a script in the function every file is evaluated in', () => {
    const wrapped = compare({}, (side) => [side.Module.wrap('X'), side.Module.wrap(''), side.Module.wrapper])
    expect(wrapped).toEqual(['(function (exports, require, module, __filename, __dirname) { X\n});', '(function (exports, require, module, __filename, __dirname) { \n});', ['(function (exports, require, module, __filename, __dirname) { ', '\n});']])
  })

  it('put a file\'s text through a Module.wrap an app has replaced', () => {
    const result = compare({ 'w.js': 'exports.injected = typeof injected; exports.args = arguments.length' }, (side) => {
      const original = side.Module.wrap
      return patched(side, 'wrap', (script) => original(`var injected = 1;${script}`), () => [side.require('./w'), side.Module.wrap('X')])
    })
    expect(result).toEqual([{ injected: 'number', args: 5 }, '(function (exports, require, module, __filename, __dirname) { var injected = 1;X\n});'])
  })

  it('put a file\'s text through a Module.wrapper an app has written into, and the replaced wrap keeps working after it is put back', () => {
    const result = compare({ 'v.js': 'exports.injected = typeof injected', 'u.js': 'exports.injected = typeof injected' }, (side) => {
      const before = side.Module.wrapper[0] as string
      side.Module.wrapper[0] = `${before}var injected = 2;`
      const changed = [side.require('./v'), side.Module.wrap('X')]
      side.Module.wrapper[0] = before
      return [changed, side.require('./u'), side.Module.wrap('X')]
    })
    expect(result).toEqual([
      [{ injected: 'number' }, '(function (exports, require, module, __filename, __dirname) { var injected = 2;X\n});'],
      { injected: 'undefined' },
      '(function (exports, require, module, __filename, __dirname) { X\n});'
    ])
  })
})
