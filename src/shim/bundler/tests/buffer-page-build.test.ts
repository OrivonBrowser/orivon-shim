// What the `Buffer` a page build gets prints and is called. A bundler renames the package's `function Buffer` (to `Buffer2`
// where the page's own `Buffer` global is in the way, to a short name when it minifies), and the unbundled tests of the
// polyfill never see that. The program is bundled through the plugin, as an app is, and run in a fresh Node: `util.inspect` of a
// buffer, the class's name and an error naming the class must read `Buffer`, as Node's do.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import { Buffer as PageBuffer } from 'buffer'
import util from 'util'
globalThis.Buffer = PageBuffer
const real = process.getBuiltinModule('node:util')
const nodeBuffer = process.getBuiltinModule('node:buffer').Buffer
const attempt = (fn) => { try { return fn() } catch (error) { return error.message } }
const sample = Buffer.from([1, 2, 3])
console.log(JSON.stringify({
  inspect: util.inspect(sample),
  inspectNode: real.inspect(nodeBuffer.from([1, 2, 3])),
  nested: util.inspect({ data: Buffer.from('hi') }),
  long: util.inspect(Buffer.alloc(52, 1)).slice(-30),
  className: Buffer.name,
  constructorName: sample.constructor.name,
  descriptor: Object.getOwnPropertyDescriptor(Buffer, 'name'),
  nodeDescriptor: Object.getOwnPropertyDescriptor(nodeBuffer, 'name'),
  badArgument: attempt(() => Buffer.from(1)),
  badArgumentNode: attempt(() => nodeBuffer.from(1)),
  received: attempt(() => Buffer.alloc(sample)),
  callForm: [attempt(() => Buffer(-1)), attempt(() => new Buffer('ab', 'bogus')), Buffer('ab').buffer.byteLength, Buffer.prototype.constructor === Buffer],
  callFormNode: [attempt(() => nodeBuffer(-1)), attempt(() => new nodeBuffer('ab', 'bogus')), nodeBuffer('ab').buffer.byteLength, nodeBuffer.prototype.constructor === nodeBuffer],
  receivedNode: attempt(() => nodeBuffer.alloc(nodeBuffer.from([1, 2, 3]))),
  invalidValue: attempt(() => Buffer.alloc(5).fill(Buffer.alloc(0))),
  invalidValueNode: attempt(() => nodeBuffer.alloc(5).fill(nodeBuffer.alloc(0)))
}))
`

let dir = ''
const outputs = new Map<string, Record<string, unknown>>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-buffer-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, `bundle-${String(minify)}.mjs`)
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
    if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
    outputs.set(String(minify), JSON.parse(run.stdout) as Record<string, unknown>)
  }
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each([['as bundled', 'false'], ['minified', 'true']])('the Buffer of a page build, %s', (_label, minify) => {
  const out = (): Record<string, unknown> => outputs.get(minify) as Record<string, unknown>

  it('prints as Node prints a buffer, whatever the bundler called the class', () => {
    expect(out().inspect).toBe('<Buffer 01 02 03>')
    expect(out().inspect).toBe(out().inspectNode)
    expect(out().nested).toBe("{ data: <Buffer 68 69> }")
    expect(out().long).toContain('... 2 more bytes>')
  })

  it('has Node\'s call form', () => {
    expect((out() as unknown as { callForm: unknown }).callForm).toEqual((out() as unknown as { callFormNode: unknown }).callFormNode)
  })

  it("is named Buffer, with the descriptor Node gives a function's name", () => {
    expect(out().className).toBe('Buffer')
    expect(out().constructorName).toBe('Buffer')
    expect(out().descriptor).toEqual(out().nodeDescriptor)
  })

  it('is named Buffer in the errors that name a class, as in Node', () => {
    expect(out().badArgument).toBe(out().badArgumentNode)
    expect(out().received).toBe(out().receivedNode)
    expect(out().received).toContain('Received an instance of Buffer')
    // The empty buffer is shown as `<Buffer>` here and `<Buffer >` in Node: the class's name is what this holds to.
    expect(out().invalidValue).toMatch(/^The argument 'value' is invalid\. Received <Buffer\b/)
    expect(out().invalidValueNode).toMatch(/^The argument 'value' is invalid\. Received <Buffer\b/)
  })
})
