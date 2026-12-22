// The one pass over an app's sources (source-pass.ts): its steps run in order, each on what the one before wrote, no
// line moves, and a file no step changes, or one of this package's own, is left to esbuild.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { afterPrologue, loadAcorn, registerSourcePass } from '../source-pass.js'
import type { SourceStep } from '../source-pass.js'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-source-pass-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function bundle (name: string, files: Record<string, string>, steps: readonly SourceStep[], own = 'own', more: BuildOptions = {}): Promise<string> {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  const built = await esbuild.build({
    entryPoints: [join(root, Object.keys(files)[0]!)], absWorkingDir: root, bundle: true, format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'pass', setup: (build) => { registerSourcePass(build, `${join(root, own)}${sep}`, steps) } }], ...more
  })
  return built.outputFiles?.[0]?.text ?? ''
}

const replace = (from: string, to: string): SourceStep => ({
  wants: (source) => source.includes(from),
  apply: async (source) => source.replaceAll(from, to)
})

describe('registerSourcePass', () => {
  it('runs its steps in order, each on what the one before wrote, over JavaScript and TypeScript', async () => {
    const text = await bundle('order', {
      'main.js': "import { b } from './b.ts'\nglobalThis.out = ['FIRST', b]\n",
      'b.ts': "export const b: string = 'FIRST'\n"
    }, [replace('FIRST', 'SECOND'), replace('SECOND', 'THIRD')])
    expect(text).toContain('THIRD')
    expect(text).not.toMatch(/FIRST|SECOND/)
  })

  it('leaves to esbuild a file no step wants, one a step declines, and one of the package\'s own', async () => {
    const applied: string[] = []
    const step: SourceStep = {
      wants: (source) => source.includes('WORD'),
      apply: async (_source, file) => { applied.push(file.slice(dir.length + 1)); return undefined }
    }
    const text = await bundle('left', {
      'main.js': "import './other.js'\nimport './own/shim.js'\nimport data from './data.json'\nglobalThis.out = ['WORD', data]\n",
      'other.js': 'globalThis.other = 1\n',
      'own/shim.js': "globalThis.shim = 'WORD'\n",
      'data.json': '"WORD"\n'
    }, [step])
    expect(applied.map((file) => file.split(sep).join('/'))).toEqual(['left/main.js'])
    expect(text).toContain('WORD')
  })

  it('gives the steps after it, and esbuild, the loader a step answers with its text', async () => {
    const seen: string[] = []
    const compile: SourceStep = { wants: (source) => source.includes('enum'), apply: async () => ({ contents: 'globalThis.out = <a />\n', loader: 'jsx' }) }
    const after: SourceStep = { wants: () => true, apply: async (_source, _file, loader) => { seen.push(loader); return undefined } }
    const text = await bundle('compiled', { 'main.ts': 'enum A { B }\n' }, [compile, after], 'own', { jsxFactory: 'h' })
    expect(seen).toEqual(['jsx'])
    expect(text).toContain('h("a"')
  })

  it('reads a file under the loader the build gives its extension', async () => {
    const loaders: string[] = []
    const step: SourceStep = { wants: () => true, apply: async (_source, _file, loader) => { loaders.push(loader); return undefined } }
    await bundle('loaders', { 'main.js': 'globalThis.out = <a />\n' }, [step], 'own', { loader: { '.js': 'jsx' }, jsxFactory: 'h' })
    expect(loaders).toEqual(['jsx'])
  })

  it('registers nothing without a step', () => {
    let registered = 0
    registerSourcePass({ onLoad: () => { registered++ }, initialOptions: {} } as never, '/own/', [])
    expect(registered).toBe(0)
  })
})

describe('afterPrologue', () => {
  it.each([
    ['', 'code\n', 'X;code\n'],
    ['a directive', "'use strict'\ncode\n", "'use strict';X;\ncode\n"],
    ['a hashbang and comments', '#!/usr/bin/env node\n// a\n/* b */\ncode\n', '#!/usr/bin/env node\n// a\n/* b */\nX;code\n']
  ])('adds on the line the code starts on (%s)', (_name, source, expected) => {
    expect(afterPrologue(source, 'X;')).toBe(expected)
    expect(afterPrologue(source, 'X;').split('\n')).toHaveLength(source.split('\n').length)
  })
})

describe('loadAcorn', () => {
  it('gives a step the parser', () => {
    expect(loadAcorn().parse('a', { ecmaVersion: 'latest' }).body).toHaveLength(1)
  })
})

describe('afterPrologue over a long run of comments', () => {
  it('reads them once', () => {
    const comments = `//${'*///'.repeat(6_250)}\n${'/**/'.repeat(6_250)}`
    const started = Date.now()
    expect(afterPrologue(`${comments}x`, 'y;')).toBe(`${comments}y;x`)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
