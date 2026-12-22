// The step that points a non-literal `import()` at the shim's loader: what it rewrites and what it leaves, that no line
// moves, and a built app loading its own files through it.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { runtimeImportStep, tokenize } from '../runtime-imports.js'

const step = runtimeImportStep({ resolve: async (name: string) => ({ errors: name === './missing' ? [{}] : [], external: false }), initialOptions: {}, esbuild } as never, () => false)

async function rewritten (source: string, loader: 'js' | 'ts' | 'tsx' = 'js'): Promise<string> {
  if (!step.wants(source, '/app/a.js')) return source
  const changed = await step.apply(source, '/app/a.js', loader)
  return changed === undefined ? source : typeof changed === 'string' ? changed : changed.contents
}

const calls = (text: string): number => text.split('Reflect.apply(').length - 1

describe('what the step rewrites', () => {
  it('takes every non-literal import(), where it stands, and no line moves', async () => {
    for (const source of [
      'import(name)', 'await import(`${dir}/x.js`)', 'import(pathToFileURL(file).href)', 'import(a, { with: { type: "json" } })',
      'x = `pre ${await import(name)} post`', 'import(/* c */ name)', 'import (\n  name\n)', 'f(/re\\)/); import(x)', 'const n = a / 2; import(x) // b / c',
      'import(import(x))', "import(c ? a : 'b')", "import('pkg/' + x)"
    ]) {
      const out = await rewritten(source)
      expect(calls(out), source).toBeGreaterThan(0)
      expect(out.split('\n').length, source).toBe(source.split('\n').length)
      expect(() => new Function(`return async () => { ${out}\n }`), out).not.toThrow()
    }
  })

  it('leaves what esbuild bundles, what is not a call, and what only looks like one', async () => {
    for (const source of [
      "import('a')", 'import(`a`)', "import(c ? 'a' : 'b')", 'import(`./x/${name}.js`)', "import('../x/' + name)",
      "// import(x)\n", "/* import(x) */", "'import(x)'", '`import(x)`', '/import(x)/', 'o.import(x)', 'o?.import(x)',
      'class A { import (x) { return x } }', 'const o = { async import(x) { } }', "import a from 'a'"
    ]) expect(await rewritten(source), source).toBe(source)
    expect(await rewritten('interface I { import(a: string): void }\ntype T = typeof import("x")', 'ts')).not.toContain('Reflect.apply(')
  })

  it('compiles JSX before it reads a file that holds such a call', async () => {
    const out = await rewritten("export default (x: string) => [<p>don't</p>, import(x)]", 'tsx')
    expect(calls(out)).toBe(1)
  })

  it('wraps a literal of register() in a file that imports module, when the build finds it', async () => {
    expect(await rewritten("import { register } from 'node:module'\nregister('./hooks.mjs', import.meta.url)")).toContain('.set(\'./hooks.mjs\',()=>import(\'./hooks.mjs\')),\'./hooks.mjs\')')
    for (const source of ["import { register } from 'node:module'\nregister('./missing', here)", "server.register('./hooks.mjs')"]) expect(await rewritten(source)).toBe(source)
  })

  it('reads strings, templates and regular expressions as one piece', () => {
    expect(tokenize("a(`x${b}y${'}'}z`, /[/)]/g)").map((token) => token.type)).toEqual(['name', 'punct', 'head', 'name', 'middle', 'string', 'tail', 'punct', 'other', 'name', 'punct'])
  })
})

describe('a built app', () => {
  let dir = ''
  let disk: RealDiskFs

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orivon-runtime-imports-'))
    disk = await createRealDiskFs()
    mkdirSync(join(disk.root, 'plugins'))
    writeFileSync(join(disk.root, 'plugins', 'one.mjs'), "import { join } from 'node:path'\nexport default join('a', 'b')\n")
    writeFileSync(join(disk.root, 'config.cjs'), 'module.exports = { rules: 2 }\n')
    ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
  })

  afterAll(() => {
    delete (globalThis as { orivon?: Orivon }).orivon
    rmSync(dir, { recursive: true, force: true })
    rmSync(disk.root, { recursive: true, force: true })
  })

  for (const [kind, minify] of [['an ES module', false], ['a CommonJS file', true]] as const) {
    it(`loads its own files by a name made at run time, from ${kind}${minify ? ', minified' : ''}`, async () => {
      const call = "async (names) => { const seen = []; for (const name of names) seen.push((await import(name)).default); return seen }"
      const entry = join(dir, `app${minify ? '-cjs.cjs' : '.mjs'}`)
      writeFileSync(entry, minify ? `module.exports = ${call}` : `export default ${call}`)
      const built = await esbuild.build({
        entryPoints: [entry], bundle: true, platform: 'browser', format: 'iife', globalName: 'app', write: false, minify, logLevel: 'silent',
        plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
      })
      const app = new Function(`${built.outputFiles[0]?.text ?? ''}\nreturn app`)() as { default: (names: string[]) => Promise<unknown[]> }
      await expect((app.default ?? (app as unknown as typeof app.default))(['/orivon/app/plugins/one.mjs', 'file:///orivon/app/config.cjs', 'data:text/javascript,export default 3'])).resolves.toEqual(['a/b', { rules: 2 }, 3])
    })
  }
})
