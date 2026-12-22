// Where a stack frame of a file `require` evaluated points, held to Node's: the line and column a frame names are the file's own,
// so `findSourceMap(file).findOrigin(line, column)` on a frame answers the origin of the line the error was made on, and a
// frame names the file even when its name holds a space or a character a `//# sourceURL=` comment cannot carry. A frame names
// the file as the `file:` URL where Node names its path, and the function as `eval` where Node's is `<anonymous>`
// (support-claims-module.test.ts holds the rows that say so).

import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { moduleSides, nodeClass, shimClass, type Side } from '../../tests/support/module-sides.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { compileWrapper } from '../cjs-loader.js'

const { both } = moduleSides()

interface SourceMaps { setSourceMapsSupport: (enabled: boolean) => void, findSourceMap: (path: string) => { findOrigin: (line: number, column: number) => unknown } | undefined }
const mapsOf = (side: Side): SourceMaps => side.Module as unknown as SourceMaps

/** The line and column each frame of `stack` that is in a file named `marker` gives. */
function positions (stack: string, marker: string): [number, number][] {
  return stack.split('\n').filter((frame) => frame.includes(marker)).map((frame) => {
    const [, line, column] = /:(\d+):(\d+)\)?$/.exec(frame) as RegExpExecArray
    return [Number(line), Number(column)]
  })
}

const SOURCE = [
  '// line 1',
  '',
  'function inner () { return new Error("e") } // line 3',
  'function outer () { return inner() }',
  'exports.stack = outer().stack // line 5',
  ''
].join('\n')

describe('the stack frames of a file the loader evaluates', () => {
  it('name the file\'s own lines and columns, as Node\'s do', () => {
    const [shim, node] = both({ 'frames.js': SOURCE })
    const seen = [shim, node].map((side) => positions((side.require('./frames.js') as { stack: string }).stack, 'frames.js'))
    expect(seen[1]).toEqual([[3, 28], [4, 28], [5, 17]])
    expect(seen[0]).toEqual(seen[1])
  })

  it('count only the head of the wrapper on a file\'s first line', () => {
    const [shim, node] = both({ 'one.js': 'exports.stack = new Error("e").stack\n' })
    const [onShim] = positions((shim.require('./one.js') as { stack: string }).stack, 'one.js')
    const [onNode] = positions((node.require('./one.js') as { stack: string }).stack, 'one.js')
    expect(onNode).toEqual([1, 17])
    expect(onShim).toEqual([1, 17 + shimClass.wrapper[0]!.length])
  })

  it('name a file whose name holds a space, a quote, a # a ? a % or a character outside ASCII, by its escaped file URL', () => {
    // A Windows folder holds no file named with a ? or a quote, which the other systems do.
    const names = ['my mod.js', "it's.js", 'a#1.js', 'what?.js', '100%.js', 'üñí.js', 'say "hi".js'].filter((name) => process.platform !== 'win32' || !/[?"]/.test(name))
    const [shim, node] = both(Object.fromEntries(names.map((name) => [name, 'exports.stack = new Error("e").stack\n'])))
    for (const name of names) {
      const stack = (shim.require(`./${name}`) as { stack: string }).stack
      // The URL as Node's own `pathToFileURL` writes it for a POSIX path (the shim's guest is one, whatever the host), with the quote escaped too: a `//# sourceURL=` comment is void at a quote.
      const url = pathToFileURL(`${shim.root}/${name}`, { windows: false }).href.replaceAll("'", '%27')
      expect(url, name).toMatch(/^file:\/\/\/[^\s'"]*$/)
      expect(stack.split('\n')[1], name).toContain(`(${url}:1:`)
      expect((node.require(`./${name}`) as { stack: string }).stack.split('\n')[1], name).toContain(`${name}:1:17`)
    }
  })

  it('give findSourceMap(file).findOrigin the origin of the line the error was made on', () => {
    // Generated line 3, column 17 (1-based) maps to orig.ts line 7, column 3.
    const map = Buffer.from(JSON.stringify({ version: 3, file: 'gen.js', sources: ['orig.ts'], names: [], mappings: ';;gBAME' })).toString('base64')
    const text = `// line 1\n\nexports.stack = new Error('e').stack // line 3, column 17\n//# sourceMappingURL=data:application/json;base64,${map}\n`
    const [shim, node] = both({ 'gen.js': text })
    const origins: unknown[] = []
    for (const side of [shim, node]) {
      mapsOf(side).setSourceMapsSupport(true)
      try {
        const stack = (side.require('./gen.js') as { stack: string }).stack
        const [[line, column]] = positions(stack, 'gen.js') as [[number, number]]
        const origin = mapsOf(side).findSourceMap(`${side.root}/gen.js`)?.findOrigin(line, column) as { lineNumber: number, columnNumber: number } | undefined
        origins.push([line, column, origin?.lineNumber, origin?.columnNumber])
      } finally {
        mapsOf(side).setSourceMapsSupport(false)
      }
    }
    expect(origins).toEqual([[3, 17, 7, 3], [3, 17, 7, 3]])
  })

  it('find the map of a file by the name its frame shows, whatever that name holds', () => {
    const map = Buffer.from(JSON.stringify({ version: 3, file: 'gen.js', sources: ['orig.ts'], names: [], mappings: 'AAAA' })).toString('base64')
    const text = `exports.stack = new Error('e').stack\n//# sourceMappingURL=data:application/json;base64,${map}\n`
    const names = ['my mod.js', "it's.js", 'a#1.js', 'ü.js']
    const [shim] = both(Object.fromEntries(names.map((name) => [name, text])))
    mapsOf(shim).setSourceMapsSupport(true)
    try {
      for (const name of names) {
        const stack = (shim.require(`./${name}`) as { stack: string }).stack
        const framed = /\((file:\/\/[^)]*?):\d+:\d+\)/.exec(stack.split('\n')[1] as string)?.[1] as string
        expect(mapsOf(shim).findSourceMap(framed), name).toBeDefined()
        expect(mapsOf(shim).findSourceMap(`${VIRTUAL_ROOT}/${name}`), name).toBe(mapsOf(shim).findSourceMap(framed))
      }
    } finally {
      mapsOf(shim).setSourceMapsSupport(false)
    }
  })

  it('keep what a file\'s text may start with and end with: a BOM, a shebang, a last line comment, "use strict"', () => {
    const [shim, node] = both({
      'bom.js': '﻿exports.ok = true',
      'shebang.js': '#!/usr/bin/env node\nexports.ok = true',
      'comment.js': 'exports.ok = true // no newline after this',
      'strict.js': '"use strict"\nexports.strict = (function () { return this === undefined })()'
    })
    for (const name of ['bom.js', 'shebang.js', 'comment.js', 'strict.js']) {
      expect(shim.require(`./${name}`), name).toEqual(node.require(`./${name}`))
    }
  })

  it('wrap a file in the text Node\'s Module.wrapper holds, and use the text of a replaced Module.wrap as it stands', () => {
    expect([...shimClass.wrapper]).toEqual([...nodeClass.wrapper])
    const exports: { wrapped?: boolean } = {}
    compileWrapper('/x.js', 'unused', '(function (exports) { exports.wrapped = true })')(exports)
    expect(exports.wrapped).toBe(true)
  })
})
