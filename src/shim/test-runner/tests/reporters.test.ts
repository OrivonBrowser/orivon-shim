import { readFileSync } from 'node:fs'
import { tap as nodeTap } from 'node:test/reporters'
import { inspect as nodeInspect } from 'node:util'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rebuild } from './support/rebuild-events.js'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'reporters')
const read = (name: string): string => readFileSync(join(fixtures, name), 'utf8')
const events = (name: string): any[] => rebuild(JSON.parse(read(name)))

type Reporters = typeof import('../reporters/index.js')

/**
 * What each reporter writes for one recorded event list, held to what Node 24.11.1's own reporters wrote for the same
 * list (`support/replay-node.cjs` made the expected files): same bytes, with or without colour. The events carry the
 * errors of a failing assertion, a thrown error and a subtest failure, so the error formatting is part of the bytes.
 */
async function collect (reporters: Reporters, name: 'spec' | 'dot' | 'tap' | 'junit' | 'lcov', list: any[]): Promise<string> {
  let out = ''
  if (name === 'spec' || name === 'lcov') {
    const reporter = name === 'spec' ? reporters.spec() : reporters.lcov()
    reporter.on('data', (chunk: string) => { out += chunk })
    const ended = new Promise<void>((resolve) => { reporter.on('end', resolve) })
    for (const event of list) reporter.write(event)
    reporter.end()
    await ended
    return out
  }
  async function * source (): AsyncGenerator<any> { yield * list }
  for await (const chunk of reporters[name](source())) out += chunk
  return out
}

beforeEach(() => { vi.spyOn(process, 'cwd').mockReturnValue('/fx') })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.doUnmock('../../polyfills/util.js'); vi.doUnmock('../../polyfills/os.js'); vi.resetModules() })

/** The reporters over a fresh module graph; `nodeInspect` swaps in Node's own `util.inspect` for the page's. */
async function load (options: { color?: boolean, nodeInspect?: boolean } = {}): Promise<Reporters> {
  vi.resetModules()
  if (options.color === true) vi.stubEnv('FORCE_COLOR', '1')
  if (options.nodeInspect === true) {
    vi.doMock('../../polyfills/util.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), inspect: nodeInspect }))
  }
  // The junit reporter writes the machine's name into every suite; a fixed one keeps the expected bytes the same everywhere.
  vi.doMock('../../polyfills/os.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), hostname: () => 'fx-host' }))
  const reporters = await import('../reporters/index.js')
  const { colors } = await import('../colors.js')
  colors.refresh()
  return reporters
}

describe('the reporters, with Node\'s own inspect: what the reporters themselves decide', () => {
  for (const name of ['spec', 'dot', 'tap', 'junit'] as const) {
    it(`${name} writes what Node's ${name} writes`, async () => {
      expect(await collect(await load({ nodeInspect: true }), name, events('events.fx.json'))).toBe(read(`plain.${name}.txt`))
    })
    it(`${name} writes what Node's ${name} writes, with FORCE_COLOR=1`, async () => {
      expect(await collect(await load({ nodeInspect: true, color: true }), name, events('events.fx.json'))).toBe(read(`color.${name}.txt`))
    })
  }

  it('lcov writes nothing for a run, since no coverage event arrives', async () => {
    expect(await collect(await load(), 'lcov', events('events.fx.json'))).toBe(read('plain.lcov.txt'))
  })

  for (const name of ['spec', 'tap', 'lcov'] as const) {
    it(`${name} writes what Node's ${name} writes for a coverage event`, async () => {
      expect(await collect(await load({ nodeInspect: true }), name, events('events.coverage.json'))).toBe(read(`coverage.${name}.txt`))
    })
  }
})

describe('the reporters, with the page\'s inspect', () => {
  it('tap writes what Node\'s tap writes: it inspects only primitives', async () => {
    expect(await collect(await load(), 'tap', events('events.fx.json'))).toBe(read('plain.tap.txt'))
  })

  for (const name of ['spec', 'dot', 'junit'] as const) {
    it(`${name} writes what Node's ${name} writes`, async () => {
      expect(await collect(await load(), name, events('events.fx.json'))).toBe(read(`plain.${name}.txt`))
    })
  }
})

describe('the tap reporter\'s escapes', () => {
  // Every control character Node escapes, a backslash that is no escape, and a hash, in the places a name, a reason and a line are written.
  const awkward = 'a\bb\fc\td\ne\rf\vg\\h#i\\n'
  const list = [
    { type: 'test:start', data: { name: awkward, nesting: 0 } },
    { type: 'test:diagnostic', data: { message: awkward, nesting: 1 } },
    { type: 'test:stdout', data: { message: `${awkward}\nsecond # line` } },
    { type: 'test:pass', data: { name: awkward, nesting: 0, testNumber: 1, details: { type: 'test', duration_ms: 1 }, skip: awkward } },
    { type: 'test:pass', data: { name: awkward, nesting: 0, testNumber: 2, details: { type: 'test', duration_ms: 1 }, todo: awkward } }
  ]

  it('are the bytes Node\'s own tap reporter writes', async () => {
    async function * source (): AsyncGenerator<any> { yield * list }
    let node = ''
    for await (const chunk of nodeTap(source())) node += chunk
    expect(node).toContain('\\\\n')
    expect(await collect(await load(), 'tap', list)).toBe(node)
  })
})
