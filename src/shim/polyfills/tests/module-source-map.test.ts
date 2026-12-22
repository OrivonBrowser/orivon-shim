// `module.SourceMap` against Node's own: a corpus of maps made by esbuild (plain, with and without `sourcesContent`,
// minified so `names` are filled, bundled from several files, and joined as an index map with `sections`), read at every
// position of the generated code with `findEntry` and `findOrigin`, and every argument error of the constructor.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { SourceMap as TypedNodeSourceMap } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, transform } from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { SourceMap, kMappings, type SourceMapOptions, type SourceMapPayload } from '../module-source-map.js'

/** Node's class, typed as this one: the typings of `node:module` lag behind the class (no `lineLengths`). */
const NodeSourceMap = TypedNodeSourceMap as unknown as typeof SourceMap

const PLAIN = 'export function add (a: number, b: number): number {\n  return a + b\n}\nexport const answer = add(40, 2)\nconsole.log(`answer ${answer}`)\n'
const CLASSY = 'class Counter {\n  #n = 0\n  inc (by = 1) { this.#n += by; return this }\n  get value () { return this.#n }\n}\nexport function run () {\n  const counter = new Counter()\n  for (let index = 0; index < 3; index++) counter.inc(index)\n  return counter.value\n}\n'

interface Made { readonly code: string, readonly payload: SourceMapPayload }

async function made (source: string, name: string, options: { minify?: boolean, sourcesContent?: boolean } = {}): Promise<Made> {
  const result = await transform(source, { loader: 'ts', sourcefile: name, sourcemap: 'external', format: 'cjs', ...options })
  return { code: result.code, payload: JSON.parse(result.map) as SourceMapPayload }
}

const directory = mkdtempSync(join(tmpdir(), 'shim-source-map-'))
afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

async function bundled (): Promise<Made> {
  mkdirSync(join(directory, 'src'), { recursive: true })
  writeFileSync(join(directory, 'src', 'plain.ts'), PLAIN)
  writeFileSync(join(directory, 'src', 'classy.ts'), CLASSY)
  writeFileSync(join(directory, 'src', 'main.ts'), "import { answer, add } from './plain'\nimport { run } from './classy'\nexport const total = add(answer, run())\n")
  const result = await build({ entryPoints: [join(directory, 'src', 'main.ts')], bundle: true, write: false, outfile: join(directory, 'out.js'), sourcemap: 'external', format: 'cjs', minify: true })
  const code = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? ''
  const map = result.outputFiles.find((file) => file.path.endsWith('.map'))?.text ?? '{}'
  return { code, payload: JSON.parse(map) as SourceMapPayload }
}

async function corpus (): Promise<Array<[string, Made]>> {
  const plain = await made(PLAIN, 'plain.ts')
  const classy = await made(CLASSY, 'classy.ts', { minify: true })
  const noContent = await made(CLASSY, 'classy.ts', { sourcesContent: false })
  const minified = await made(PLAIN, 'plain.ts', { minify: true })
  const several = await bundled()
  const sectioned: Made = {
    code: `${plain.code}${minified.code}`,
    payload: {
      version: 3,
      file: 'joined.js',
      sections: [
        { offset: { line: 0, column: 0 }, map: plain.payload },
        { offset: { line: plain.code.split('\n').length - 1, column: 0 }, map: minified.payload },
        { offset: { line: plain.code.split('\n').length + 3, column: 12 }, map: noContent.payload }
      ]
    }
  }
  return [['plain', plain], ['minified with names', classy], ['without sourcesContent', noContent], ['bundled from three files', several], ['index map with sections', sectioned], ['minified plain', minified]]
}

/** Every position of the generated code and a few past its end, as `findEntry` (0-based) and `findOrigin` (1-based) take them. */
function positions (code: string): Array<[number, number]> {
  const lines = code.split('\n')
  const out: Array<[number, number]> = []
  for (let line = -1; line <= lines.length + 2; line++) {
    const width = (lines[line]?.length ?? 4) + 3
    for (let column = -1; column <= Math.min(width, 90); column++) out.push([line, column])
  }
  return out
}

describe('SourceMap against Node over maps made by esbuild', () => {
  it('has the shape of Node\'s class', () => {
    expect(SourceMap.name).toBe(NodeSourceMap.name)
    expect(SourceMap.length).toBe(NodeSourceMap.length)
    const describeKeys = (target: object): string[] => Reflect.ownKeys(target).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(target, key) as PropertyDescriptor
      return `${String(key)}:${descriptor.get !== undefined ? 'get' : typeof descriptor.value}:${String(descriptor.enumerable)}:${String(descriptor.configurable)}:${String(descriptor.writable)}`
    })
    expect(describeKeys(SourceMap.prototype)).toEqual(describeKeys(NodeSourceMap.prototype))
    expect(describeKeys(SourceMap)).toEqual(describeKeys(NodeSourceMap))
    expect(SourceMap.prototype.findEntry.length).toBe(NodeSourceMap.prototype.findEntry.length)
    expect(SourceMap.prototype.findOrigin.length).toBe(NodeSourceMap.prototype.findOrigin.length)
  })

  it('answers the payload, the line lengths, findEntry and findOrigin as Node does, at every position', async () => {
    for (const [name, { code, payload }] of await corpus()) {
      const lineLengths = code.split('\n').map((line) => line.length)
      const node = new NodeSourceMap(payload, { lineLengths })
      const shim = new SourceMap(payload, { lineLengths })
      expect(shim.payload, name).toStrictEqual(node.payload)
      expect(shim.lineLengths, name).toStrictEqual(node.lineLengths)
      for (const [line, column] of positions(code)) {
        expect(shim.findEntry(line, column), `${name} findEntry ${String(line)}:${String(column)}`).toStrictEqual(node.findEntry(line, column))
        expect(shim.findOrigin(line + 1, column + 1), `${name} findOrigin ${String(line + 1)}:${String(column + 1)}`).toStrictEqual(node.findOrigin(line + 1, column + 1))
      }
    }
  }, 60_000)

  it('has the mappings Node has, sorted and with the entries it has', async () => {
    for (const [name, { payload }] of await corpus()) {
      const mappings = (new SourceMap(payload) as unknown as Record<symbol, unknown[][]>)[kMappings]
      const nodeMappings = Object.getOwnPropertySymbols(NodeSourceMap.prototype).map((symbol) => (new NodeSourceMap(payload) as unknown as Record<symbol, unknown[][]>)[symbol])[0]
      expect(mappings, name).toStrictEqual(nodeMappings)
      expect(mappings?.length ?? 0, name).toBeGreaterThan(0)
    }
  })

  it('names the original source and the symbol, so a minified build maps back', async () => {
    const { code, payload } = await made(CLASSY, 'classy.ts', { minify: true })
    const shim = new SourceMap(payload)
    const origins = positions(code).map(([line, column]) => shim.findOrigin(line + 1, column + 1)).filter((origin) => origin.fileName !== undefined)
    expect(origins.length).toBeGreaterThan(10)
    expect(new Set(origins.map((origin) => origin.fileName))).toEqual(new Set(['classy.ts']))
    expect(origins.some((origin) => origin.name !== undefined)).toBe(true)
  })

  it('copies the payload, the arrays inside it and the line lengths, as Node does', () => {
    const lineLengths = [3, 5]
    const original: SourceMapPayload = { version: 3, sources: ['a.ts'], names: ['n'], mappings: 'AAAA', extra: { kept: true } }
    for (const Class of [NodeSourceMap, SourceMap]) {
      const map = new Class(original, { lineLengths })
      original.sources?.push('b.ts')
      lineLengths.push(7)
      const payload = map.payload
      expect(payload.sources).toEqual(['a.ts'])
      payload.sources?.push('c.ts')
      expect(map.payload.sources).toEqual(['a.ts'])
      expect(map.payload).not.toBe(map.payload)
      expect(map.payload.extra).toBe(original.extra)
      expect(map.lineLengths).toEqual([3, 5, 7])
      expect(map.lineLengths).not.toBe(map.lineLengths)
      original.sources?.pop()
      lineLengths.pop()
    }
  })

  it('keeps no line lengths for an empty or a non-array option, and ignores an inherited payload key', () => {
    for (const Class of [NodeSourceMap, SourceMap]) {
      const base: SourceMapPayload = { sources: [], mappings: '' }
      expect(new Class(base, { lineLengths: [] }).lineLengths).toBeUndefined()
      expect(new Class(base, { lineLengths: 'ab' as unknown as number[] }).lineLengths).toBeUndefined()
      expect(new Class(base, 5 as unknown as undefined).lineLengths).toBeUndefined()
      expect(new Class(base).lineLengths).toBeUndefined()
      const inherited: SourceMapPayload = Object.create({ inherited: 1 }) as SourceMapPayload
      inherited.sources = []
      inherited.mappings = ''
      expect(Object.keys(new Class(inherited).payload)).toEqual(['sources', 'mappings'])
    }
  })

  it('subclasses and needs new, as Node\'s does', () => {
    class Sub extends SourceMap {}
    const sub = new Sub({ sources: [], mappings: '' })
    expect(sub).toBeInstanceOf(SourceMap)
    expect(() => (SourceMap as unknown as (payload: object) => unknown)({})).toThrow("Class constructor SourceMap cannot be invoked without 'new'")
  })
})

/** What a call threw, or `returned`; the name, code and message are what an app branches on. */
function outcome (call: () => unknown): unknown {
  try {
    return { returned: call() }
  } catch (error) {
    const thrown = error as { name?: string, code?: string, message?: string }
    return { threw: [thrown.name, thrown.code, thrown.message] }
  }
}

/** A signed integer as a base64 VLQ, the way a source map writes it; `negativeZero` writes the digit that means -0. */
function vlq (value: number, negativeZero = false): string {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let rest = negativeZero ? 1 : value < 0 ? (-value * 2) + 1 : value * 2
  let out = ''
  do {
    let digit = rest % 32
    rest = Math.floor(rest / 32)
    if (rest > 0) digit += 32
    out += digits[digit]
  } while (rest > 0)
  return out
}

describe('SourceMap decodes the integers of a segment as Node does', () => {
  it('reads values at the edges of 32 bits, -0 and a seeded run of random segments', () => {
    let seed = 20241219
    const random = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
    const pick = (): number => {
      const kind = Math.floor(random() * 6)
      if (kind === 0) return 0
      if (kind === 1) return Math.floor(random() * 40) - 20
      if (kind === 2) return Math.floor(random() * 100000) - 50000
      if (kind === 3) return 2 ** 31 - 1 - Math.floor(random() * 4)
      if (kind === 4) return -(2 ** 31) + Math.floor(random() * 4)
      return Math.floor(random() * 2 ** 31) * (random() < 0.5 ? -1 : 1)
    }
    for (let round = 0; round < 40; round++) {
      let mappings = ''
      for (let line = 0; line < 3; line++) {
        const segments: string[] = []
        for (let index = 0; index < 4; index++) {
          const parts = [vlq(pick(), random() < 0.1)]
          if (random() < 0.8) parts.push(vlq(random() < 0.7 ? 0 : Math.floor(random() * 3) - 1), vlq(pick() % 5000), vlq(pick() % 5000))
          if (parts.length === 4 && random() < 0.5) parts.push(vlq(Math.floor(random() * 5) - 2))
          segments.push(parts.join(''))
        }
        mappings += `${line === 0 ? '' : ';'}${segments.join(',')}`
      }
      const payload: SourceMapPayload = { version: 3, sources: ['a.ts', 'b.ts'], names: ['x', 'y', 'z'], mappings }
      const node = new NodeSourceMap(payload)
      const shim = new SourceMap(payload)
      expect((shim as unknown as Record<symbol, unknown>)[kMappings], mappings).toStrictEqual((node as unknown as Record<symbol, unknown>)[Object.getOwnPropertySymbols(NodeSourceMap.prototype)[0] as symbol])
      for (const [line, column] of [[0, 0], [0, 1000], [1, 0], [1, 3], [2, 500], [3, 0], [-1, 0], [0, -2147483648], [0, 2147483647]] as Array<[number, number]>) {
        expect(shim.findEntry(line, column), `${mappings} at ${String(line)}:${String(column)}`).toStrictEqual(node.findEntry(line, column))
      }
    }
  })
})

describe('SourceMap refuses a bad payload as Node does', () => {
  const sourcesOnly = (more: object): SourceMapPayload => ({ sources: ['a'], mappings: 'AAAA;AACA', ...more })
  const payloads: Array<[string, unknown, unknown?]> = [
    ['nothing', undefined],
    ['null', null],
    ['an array', []],
    ['a string', 'x'],
    ['a number', 5],
    ['a function', () => {}],
    ['a named function', function named () {}],
    ['an empty object', {}],
    ['no mappings', { sources: [] }],
    ['mappings that are undefined', { sources: [], mappings: undefined }],
    ['mappings that are a number', { sources: [], mappings: 5 }],
    ['sources that are text', { sources: 'ab', mappings: '' }],
    ['sources with a length only', { sources: { length: 1 }, mappings: 'AAAA' }],
    ['a section with no offset', { sections: [{ map: { sources: ['a'], mappings: 'AAAA' } }] }],
    ['a section with no map', { sections: [{ offset: { line: 0, column: 0 } }] }],
    ['sections that are a number', { sections: 5 }],
    ['sections that are null', { sections: null, sources: [], mappings: '' }],
    ['an empty list of sections', { sections: [] }],
    ['mappings of characters outside base64', sourcesOnly({ mappings: '!!!!,A;?' })],
    ['a truncated segment', sourcesOnly({ mappings: 'g' })],
    ['a long segment', sourcesOnly({ mappings: 'gggggggB,D,AAAA,CAAC' })],
    ['negative deltas', sourcesOnly({ mappings: 'DAAD,EAAC' })],
    ['a name index out of range', sourcesOnly({ names: ['n'], mappings: 'AAAAC,CAAAE' })],
    ['a source index out of range', sourcesOnly({ mappings: 'AAAA,CCAA' })],
    ['options that are null', sourcesOnly({}), null],
    ['options that are a string', sourcesOnly({}), 'x']
  ]

  it.each(payloads)('%s', (_name, payload, options) => {
    const asked = (Class: typeof SourceMap): unknown => outcome(() => {
      const map = options === undefined ? new Class(payload as SourceMapPayload) : new Class(payload as SourceMapPayload, options as SourceMapOptions)
      return { entries: [[0, 0], [0, 1], [0, 5], [1, 0], [1, 1], [2, 0]].map(([line, column]) => map.findEntry(line as number, column as number)), payload: map.payload }
    })
    expect(asked(SourceMap)).toStrictEqual(asked(NodeSourceMap))
  })

  it('reads positions given as other types the way Node does', () => {
    const payload = sourcesOnly({})
    const node = new NodeSourceMap(payload)
    const shim = new SourceMap(payload)
    for (const args of [[], ['0', '0'], [1, 0], [-1, 0], [Number.NaN, 0], [0n, 0], [0, undefined], [1.5, 0.5], [Infinity, 0]] as unknown[][]) {
      expect(outcome(() => (shim.findEntry as (...a: unknown[]) => unknown)(...args)), JSON.stringify(args, (_k, v) => typeof v === 'bigint' ? `${String(v)}n` : v === undefined ? 'undefined' : v)).toStrictEqual(outcome(() => (node.findEntry as (...a: unknown[]) => unknown)(...args)))
      expect(outcome(() => (shim.findOrigin as (...a: unknown[]) => unknown)(...args))).toStrictEqual(outcome(() => (node.findOrigin as (...a: unknown[]) => unknown)(...args)))
    }
  })
})
