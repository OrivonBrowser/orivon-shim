// `module.findSourceMap` and the `//# sourceMappingURL=` reading behind it, against Node's own. Node runs in a child
// process (turning source maps on changes how its own errors are written), over the same files on a real disk; the shim
// reads them through a fake `orivon.fs`, and `observeSourceMap` stands in for the loader that is about to evaluate each.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Script } from 'node:vm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const MAP = '{"version":3,"file":"gen.js","sourceRoot":"","sources":["orig.ts","../up/two.ts","/abs/three.ts"],"sourcesContent":["const a = 1","two",null],"names":["a","b"],"mappings":"AAAA,SAASA,CAAC;AACX,OCDA"}'
const MIN_MAP = '{"version":3,"sources":["x.ts"],"mappings":"AAAA"}'
const ROOT_MAP = '{"version":3,"sources":["x.ts"],"sourceRoot":"/root/","mappings":"AAAA"}'
const comment = (value: string): string => `//# sourceMappingURL=${value}\n`

/** One file per way a `sourceMappingURL` can go: every one is valid JavaScript, so Node can run it. */
const FIXTURES: Record<string, string> = {
  'side.js.map': MAP,
  'min.js.map': MIN_MAP,
  'root.js.map': ROOT_MAP,
  'bad.js.map': 'not json',
  'side.js': `module.exports = 1\n${comment('side.js.map')}`,
  'datab64.js': `module.exports = 2\n${comment(`data:application/json;base64,${Buffer.from(MAP).toString('base64')}`)}`,
  'datajson.js': `module.exports = 3\n${comment(`data:application/json,${MAP}`)}`,
  'datacompact.js': `module.exports = 3\n${comment('data:application/json,{"version":3}')}`,
  'datacharset.js': `module.exports = 3\n${comment(`data:application/json;charset=utf-8;base64,${Buffer.from(MIN_MAP).toString('base64')}`)}`,
  'datatext.js': `module.exports = 3\n${comment('data:text/plain,abc')}`,
  'missing.js': `module.exports = 4\n${comment('missing.js.map')}`,
  'bad.js': `module.exports = 5\n${comment('bad.js.map')}`,
  'plain.js': 'module.exports = 7\n',
  'http.js': `module.exports = 9\n${comment('http://example.test/x.map')}`,
  'two.js': `module.exports = 10\n${comment('a.map')}${comment('side.js.map')}`,
  'min.js': `module.exports = 11\n${comment('min.js.map')}`,
  'root.js': `module.exports = 12\n${comment('root.js.map')}`,
  'crlf.js': `module.exports = 13\r\nvar line2 = 3\n${comment('min.js.map')}`,
  'wide.js': `module.exports = '\u{1f600} x'\n var z = 1\n${comment('min.js.map')}`,
  'block.js': 'module.exports = 14\n/*# sourceMappingURL=min.js.map */',
  'emptyobj.js': `module.exports = 15\n${comment('data:application/json;base64,e30=')}`,
  'nosources.js': `module.exports = 16\n${comment('data:application/json,{"version":3}')}`,
  'quoted.js': `module.exports = 17\n${comment('"min.js.map"')}`,
  'trailing.js': 'module.exports = 18\n//# sourceMappingURL=min.js.map   \n',
  'extra.js': `module.exports = 19\n//# sourceMappingURL=min.js.map extra\n`,
  'atsign.js': 'module.exports = 20\n//@ sourceMappingURL=min.js.map\n',
  'later-empty.js': `module.exports = 21\n${comment('min.js.map')}//# sourceMappingURL=\n`,
  'aliased.js': `module.exports = 22\n//# sourceURL=/virtual/alias.js\n${comment('min.js.map')}`,
  'relative-alias.js': `module.exports = 23\n//# sourceURL=relative.js\n${comment('min.js.map')}`,
  'in-string.js': `module.exports = '//# sourceMappingURL=min.js.map'\n`,
  'upper.js': `module.exports = 24\n//# SourceMappingURL=min.js.map\n`,
  'no-comma.js': `module.exports = 25\n${comment('data:application/json;base64')}`,
  'empty-http.js': `module.exports = 26\n${comment('http://')}`,
  'node_modules/dep/side.js.map': MAP,
  'node_modules/dep/index.js': `module.exports = 6\n${comment('side.js.map')}`
}

const FILES = Object.keys(FIXTURES).filter((name) => name.endsWith('.js'))

/** The queries asked after the loads: `{base}` is where the files are. */
const QUERIES: string[] = [
  ...FILES.map((name) => `{base}/${name}`),
  '{url}/side.js', '{url}/datab64.js', '{base}/./side.js', 'side.js', 'min.js', '/virtual/alias.js', 'file:///virtual/alias.js', 'relative.js',
  'node:fs', 'fs', '', 'file://%', 'foo://bar', '{base}/missing-file.js', '{base}/node_modules/dep/index.js'
]

const directory = mkdtempSync(join(tmpdir(), 'shim-find-source-map-'))
afterAll(() => { rmSync(directory, { recursive: true, force: true }) })
for (const [name, text] of Object.entries(FIXTURES)) {
  mkdirSync(dirname(join(directory, name)), { recursive: true })
  writeFileSync(join(directory, name), text)
}

type Mode = 'on' | 'nodeModules' | 'late' | 'off after'

interface Run {
  readonly threw: Record<string, boolean>
  readonly found: Record<string, unknown>
}

/** Node's answers: a child that sets the flag as the mode says, requires every file, and asks every query. */
function nodeRun (mode: Mode): Run {
  const child = `
    const m = require('module'); const path = require('path'); const { pathToFileURL } = require('url')
    const { dir, mode, files, queries } = JSON.parse(process.argv[1])
    const flag = (on, options) => m.setSourceMapsSupport(on, options)
    const threw = {}; const found = {}
    if (mode === 'on' || mode === 'off after') flag(true)
    if (mode === 'nodeModules') flag(true, { nodeModules: true })
    for (const file of files) { try { require(path.join(dir, file)); threw[file] = false } catch { threw[file] = true } }
    if (mode === 'late') flag(true)
    if (mode === 'off after') flag(false)
    for (const query of queries) {
      const asked = query.replace('{base}', dir).replace('{url}', pathToFileURL(dir).href)
      const map = m.findSourceMap(asked)
      found[query] = map === undefined ? null : { payload: map.payload, lineLengths: map.lineLengths, instance: map instanceof m.SourceMap }
    }
    console.log(JSON.stringify({ threw, found }))
  `
  const out = execFileSync(process.execPath, ['-e', child, JSON.stringify({ dir: directory, mode, files: FILES, queries: QUERIES })], { cwd: directory, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_V8_COVERAGE: '' } })
  return JSON.parse(out.replaceAll(`file://${directory}`, 'file://BASE').replaceAll(`file://${dirname(directory)}`, 'file://PARENT')) as Run
}

const files = new Map<string, string>()

beforeEach(() => {
  files.clear()
  for (const [name, text] of Object.entries(FIXTURES)) files.set(name, text)
  ;(globalThis as GlobalWithOrivon).orivon = {
    fs: {
      readFileSync: (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('ENOENT'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
        return new TextEncoder().encode(text)
      }
    }
  } as unknown as Orivon
  vi.spyOn(process, 'cwd').mockReturnValue(VIRTUAL_ROOT)
  vi.resetModules()
  // The flag is the registered slot on the global, which a reset of the modules does not clear: each run starts with it off.
  Reflect.deleteProperty(globalThis, Symbol.for('orivon.process.sourceMaps'))
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  Reflect.deleteProperty(globalThis, Symbol.for('orivon.process.sourceMaps'))
  vi.restoreAllMocks()
})

/** The shim's answers to the same script, the loader's part played by `observeSourceMap`. */
async function shimRun (mode: Mode): Promise<Run> {
  const { setSourceMapsSupport } = await import('../module-source-maps.js')
  const { findSourceMap, observeSourceMap } = await import('../module-find-source-map.js')
  const { SourceMap } = await import('../module-source-map.js')
  const threw: Record<string, boolean> = {}
  const found: Record<string, unknown> = {}
  if (mode === 'on' || mode === 'off after') setSourceMapsSupport(true)
  if (mode === 'nodeModules') setSourceMapsSupport(true, { nodeModules: true })
  for (const file of FILES) {
    try {
      observeSourceMap(`${VIRTUAL_ROOT}/${file}`, FIXTURES[file] as string)
      threw[file] = false
    } catch {
      threw[file] = true
    }
  }
  if (mode === 'late') setSourceMapsSupport(true)
  if (mode === 'off after') setSourceMapsSupport(false)
  for (const query of QUERIES) {
    const asked = query.replace('{base}', VIRTUAL_ROOT).replace('{url}', `file://${VIRTUAL_ROOT}`)
    const map = findSourceMap(asked)
    found[query] = map === undefined ? null : { payload: map.payload, lineLengths: map.lineLengths, instance: map instanceof SourceMap }
  }
  return JSON.parse(JSON.stringify({ threw, found }).replaceAll(`file://${VIRTUAL_ROOT}`, 'file://BASE').replaceAll(`file://${dirname(VIRTUAL_ROOT)}`, 'file://PARENT')) as Run
}

describe('findSourceMap answers as Node does for the files the loader ran', () => {
  it.each(['on', 'nodeModules', 'late', 'off after'] as Mode[])('support %s: every file, every way of asking', async (mode) => {
    const node = nodeRun(mode)
    const shim = await shimRun(mode)
    expect(shim.threw).toStrictEqual(node.threw)
    for (const query of QUERIES) expect(shim.found[query], `${mode}: ${query}`).toStrictEqual(node.found[query])
  }, 60_000)

  it('finds maps in the cases the table of files was made to hold, so the comparison is not empty', async () => {
    const shim = await shimRun('nodeModules')
    const found = FILES.filter((name) => shim.found[`{base}/${name}`] !== null)
    expect(found).toEqual(expect.arrayContaining(['side.js', 'datab64.js', 'two.js', 'min.js', 'root.js', 'crlf.js', 'wide.js', 'trailing.js', 'atsign.js', 'aliased.js', 'node_modules/dep/index.js']))
    const missing = FILES.filter((name) => shim.found[`{base}/${name}`] === null)
    expect(missing).toEqual(expect.arrayContaining(['plain.js', 'missing.js', 'bad.js', 'http.js', 'block.js', 'extra.js', 'later-empty.js', 'in-string.js', 'upper.js']))
    expect(shim.threw['no-comma.js']).toBe(true)
    expect(shim.threw['empty-http.js']).toBe(true)
  })

  it('answers the same SourceMap for a file every time, and a new one after the file is loaded again', async () => {
    const { setSourceMapsSupport } = await import('../module-source-maps.js')
    const { findSourceMap, observeSourceMap } = await import('../module-find-source-map.js')
    setSourceMapsSupport(true)
    observeSourceMap(`${VIRTUAL_ROOT}/min.js`, FIXTURES['min.js'] as string)
    const first = findSourceMap(`${VIRTUAL_ROOT}/min.js`)
    expect(first).toBeDefined()
    expect(findSourceMap(`${VIRTUAL_ROOT}/min.js`)).toBe(first)
    expect(findSourceMap(`file://${VIRTUAL_ROOT}/min.js`)).toBe(first)
    files.set('min.js.map', MAP)
    observeSourceMap(`${VIRTUAL_ROOT}/min.js`, FIXTURES['min.js'] as string)
    const second = findSourceMap(`${VIRTUAL_ROOT}/min.js`)
    expect(second).not.toBe(first)
    expect(second?.payload.sources).toHaveLength(3)
    observeSourceMap(`${VIRTUAL_ROOT}/min.js`, 'module.exports = 1\n')
    expect(findSourceMap(`${VIRTUAL_ROOT}/min.js`)).toBe(second)
  })

  it('never throws from findSourceMap, whatever it is asked', async () => {
    const { findSourceMap } = await import('../module-find-source-map.js')
    for (const value of [undefined, null, 5, {}, [], Symbol('x'), () => {}, 'a\u0000b', '\\\\', 'file://\u0000']) {
      expect(findSourceMap(value as string)).toBeUndefined()
    }
  })
})

describe('the comments of a source, as the engine reads them', () => {
  const sources: Record<string, string> = {
    basic: '//# sourceMappingURL=a.map',
    'at sign': '//@ sourceMappingURL=a.map',
    'no space after the marker': '//#sourceMappingURL=a.map',
    'two spaces after the marker': '//#  sourceMappingURL=a.map',
    'a tab': '//#\tsourceMappingURL=a.map',
    'a no-break space': '//#\u00a0sourceMappingURL=a.map',
    'a byte order mark': '//#\ufeffsourceMappingURL=a.map',
    'an em space': '//#\u2003sourceMappingURL=a.map',
    'an ideographic space': '//#\u3000sourceMappingURL=a.map',
    'space around the equals sign': '//# sourceMappingURL = a.map',
    'space after the equals sign': '//# sourceMappingURL=   a.map',
    'space after the value': '//# sourceMappingURL=a.map   ',
    'tabs after the value': '//# sourceMappingURL=a.map\t \t',
    'text after the value': '//# sourceMappingURL=a.map extra',
    'a double quoted value': '//# sourceMappingURL="a.map"',
    'a single quoted value': "//# sourceMappingURL='a.map'",
    'a quote inside the value': '//# sourceMappingURL=a"b.map',
    'a space before the marker': '// # sourceMappingURL=a.map',
    'a block comment': '/*# sourceMappingURL=a.map */',
    'inside a block comment on one line': '/* //# sourceMappingURL=in-block.map */',
    'a carriage return': '//# sourceMappingURL=a.map\r',
    'a line separator after the value': '//# sourceMappingURL=a.map\u2028x',
    'an empty value': '//# sourceMappingURL=',
    'a value of spaces': '//# sourceMappingURL=  ',
    'two comments': '//# sourceMappingURL=a.map\n//# sourceMappingURL=b.map',
    'a later quoted one': '//# sourceMappingURL=a.map\n//# sourceMappingURL="b.map"',
    'a later empty one': '//# sourceMappingURL=a.map\n//# sourceMappingURL=',
    'a later one with text after it': '//# sourceMappingURL=a.map\n//# sourceMappingURL=b.map c',
    'both names': '//# sourceMappingURL=a.map\n//# sourceURL=x.js',
    'both names reversed': '//# sourceURL=x.js\n//# sourceMappingURL=a.map',
    'a source url': '//# sourceURL=/abs/x.js',
    'a quoted source url': '//# sourceURL="x.js"',
    'after code': 'var a = 1 //# sourceMappingURL=a.map',
    'after comment text': '// note //# sourceMappingURL=a.map',
    'upper case name': '//# SourceMappingURL=a.map',
    'a longer name': '//# sourceMappingURLx=a.map',
    'a prefixed name': '//# xsourceMappingURL=a.map',
    'no equals sign': '//# sourceMappingURL a.map',
    'in a string': 'var s = "//# sourceMappingURL=a.map"',
    'in a string after an escape': 'var s = "x\\n//# sourceMappingURL=a.map"',
    'after a string': 'var s = "x" //# sourceMappingURL=a.map',
    'after a template': 'var s = `x` //# sourceMappingURL=a.map',
    'a data url': '//# sourceMappingURL=data:application/json;base64,e30=',
    'a data url with spaces': '//# sourceMappingURL=data:application/json,{"a": 1}',
    'a fragment': '//# sourceMappingURL=a.map#frag',
    'non-ASCII letters': '//# sourceMappingURL=é.map',
    'a null character': '//# sourceMappingURL=a\u0000b',
    'a vertical tab': '//# sourceMappingURL=a\u000bb',
    'a form feed': '//# sourceMappingURL=a\u000cb'
  }

  it.each(Object.entries(sources))('%s', async (_name, text) => {
    const { magicComments } = await import('../module-find-source-map.js')
    const script = new Script(`module.exports = 1\n${text}\nvar z = 2\n`) as Script & { sourceMapURL?: string, sourceURL?: string }
    expect(magicComments(`module.exports = 1\n${text}\nvar z = 2\n`)).toStrictEqual({ sourceURL: script.sourceURL ?? '', sourceMappingURL: script.sourceMapURL ?? '' })
  })

  it.each([['a template literal', 'var s = `\n//# sourceMappingURL=a.map\n`\n'], ['a block comment', '/*\n//# sourceMappingURL=a.map\n*/\n']])('takes a comment inside %s that spans lines for a comment, which the engine does not', async (_name, text) => {
    const { magicComments } = await import('../module-find-source-map.js')
    expect((new Script(text) as Script & { sourceMapURL?: string }).sourceMapURL).toBeUndefined()
    expect(magicComments(text).sourceMappingURL).toBe('a.map')
  })
})
