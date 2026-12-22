// The step that points a non-literal `import()` at the shim's loader: what it rewrites and what it leaves, that no line
// moves, and a built app loading its own files through it.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { OPENING, runtimeImportStep } from '../runtime-imports.js'

const step = runtimeImportStep({ resolve: async (name: string) => ({ errors: name === './missing' ? [{}] : [], external: false }), initialOptions: {}, esbuild } as never, () => false)

async function rewritten (source: string, loader: 'js' | 'ts' = 'js'): Promise<string> {
  if (!step.wants(source, '/app/a.js')) return source
  // A file that is compiled first is one esbuild reads from a disk.
  const root = loader === 'js' ? undefined : mkdtempSync(join(tmpdir(), 'orivon-runtime-typed-'))
  const file = root === undefined ? '/app/a.js' : join(root, `a.${loader}`)
  if (root !== undefined) writeFileSync(file, source)
  const changed = await step.apply(source, file, loader)
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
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
    const root = mkdtempSync(join(tmpdir(), 'orivon-runtime-jsx-'))
    const file = join(root, 'a.tsx')
    const source = "export default (x: string) => [<p>don't</p>, import(x)]"
    writeFileSync(file, source)
    const changed = await step.apply(source, file, 'tsx')
    rmSync(root, { recursive: true, force: true })
    expect(calls(typeof changed === 'object' ? changed.contents : '')).toBe(1)
  })

  it('wraps a literal of register() in a file that imports module, when the build finds it', async () => {
    expect(await rewritten("import { register } from 'node:module'\nregister('./hooks.mjs', import.meta.url)")).toMatch(/\.set\('\.\/hooks\.mjs',\(\)=>import\((?:\/\* [^*]+ \*\/ )*'\.\/hooks\.mjs'\)\),'\.\/hooks\.mjs'\)/)
    for (const source of ["import { register } from 'node:module'\nregister('./missing', here)", "server.register('./hooks.mjs')"]) expect(await rewritten(source)).toBe(source)
  })

  it('leaves a private method named import, and a call that only a regular expression or a continued string holds', async () => {
    for (const source of [
      'class A { async #import (n) { return n } load (n) { return this.#import(n) } }',
      'if (a) /import(x)/.test(b)',
      'var a = "say \\"hi\\""; if(a)/["]/.test(a)&&console.log("a string that says import(name) here")',
      'while(m=x)/"/.exec(y);var s="import(x)";',
      'const help = "usage:\\\r\n  import(name) loads a plugin"\r\nconsole.log(help)\r\n',
      'if(a)/`/.test(b);const s="import(x)";const t=`q`'
    ]) expect(await rewritten(source), source).toBe(source)
    expect(calls(await rewritten('if(a)/["]/.test(b)&&c("see import(x) here");import(y)'))).toBe(1)
    expect(calls(await rewritten('import((a, b)); import/* c */(d, { with: { type: "json" } },)'))).toBe(2)
  })

  it('leaves TypeScript signatures named import, which are no calls', async () => {
    for (const source of [
      'interface Store { import(data?: string): void }\nclass S implements Store { import (data?: string): void {} }',
      'interface Store { import(data): void }\nclass S implements Store { import (data) {} }',
      'declare class B { import(x): void }'
    ]) expect(await rewritten(source, 'ts'), source).toBe(source)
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
    // The app is run from this machine's disk here, by file addresses a drive letter breaks; a page's are web addresses.
    it.skipIf(process.platform === 'win32')(`loads its own files by a name made at run time, from ${kind}${minify ? ', minified' : ''}`, async () => {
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

describe('a TypeScript or JSX file that holds such a call', () => {
  let root = ''
  beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'orivon-runtime-tsconfig-')) })
  afterAll(() => { rmSync(root, { recursive: true, force: true }) })

  /** Bundles `files` through the plugin and answers what the bundle logs under Node. */
  async function logged (name: string, files: Record<string, string>, entry: string): Promise<string> {
    const at = join(root, name)
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(at, path)), { recursive: true })
      writeFileSync(join(at, path), contents)
    }
    const built = await esbuild.build({ entryPoints: [join(at, entry)], absWorkingDir: at, bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))] })
    writeFileSync(join(at, 'out.cjs'), `globalThis.self=globalThis;${built.outputFiles[0]?.text ?? ''}`)
    const ran = spawnSync(process.execPath, ['--no-warnings', join(at, 'out.cjs')], { encoding: 'utf8' })
    expect(ran.stderr).toBe('')
    return ran.stdout.trim()
  }

  it("is compiled as its tsconfig.json says: the JSX runtime", async () => {
    await expect(logged('jsx', {
      'tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "tiny" } }',
      'node_modules/tiny/package.json': '{ "name": "tiny" }',
      'node_modules/tiny/jsx-runtime.js': 'export const jsx = (t) => "automatic " + t; export const jsxs = jsx',
      'app.tsx': 'const load = (name: string) => import(name)\nconsole.log(<b />, typeof load)\n'
    }, 'app.tsx')).resolves.toBe('automatic b function')
  })

  it('is compiled as its tsconfig.json says: the decorators', async () => {
    await expect(logged('decorators', {
      'tsconfig.json': '{ "compilerOptions": { "experimentalDecorators": true, "jsx": "react", "jsxFactory": "h" } }',
      'app.tsx': "const h = (t: string) => t\nfunction log (target: object, key: string) { console.log('decorated', key) }\nclass A { @log method () { return <b /> } }\nconst load = (n: string) => import(n)\nconsole.log(new A().method(), typeof load)\n"
    }, 'app.tsx')).resolves.toBe('decorated method\nb function')
  })
})

describe('an import() written in a string Function or eval compiles', () => {
  let root = ''
  beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'orivon-runtime-compiled-')) })
  afterAll(() => { rmSync(root, { recursive: true, force: true }) })

  const FILES = {
    'lib/dep.mjs': "export default 'dep'",
    'lib/forms.cjs': `const load = new Function('s', 'return import(s)')
const lazy = new Function('return import("./dep.mjs")')
const indirect = (0, eval)('s => import(s)')
const direct = eval('import("./dep.mjs")')
const factory = Function("return filePath => import(filePath)")()
let later
later = new Function('module', 'return import(module)')
module.exports = Promise.all([load('./dep.mjs'), lazy(), indirect('./dep.mjs'), direct, factory('./dep.mjs'), later('./dep.mjs'), load('node:path')])
  .then((all) => all.map((one) => one.default.sep ?? one.default))
  .then(async (all) => all.concat(await load(['./no', 'where.mjs'].join('-')).catch((error) => error.code)))
`,
    'app.mjs': "import all from './lib/forms.cjs'\nall.then((seen) => console.log(JSON.stringify(seen)))\n"
  }

  function write (name: string, files: Record<string, string>): string {
    const at = join(root, name)
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(at, path)), { recursive: true })
      writeFileSync(join(at, path), contents)
    }
    return at
  }

  it.each([false, true])('loads as Node does, from the file that wrote it (minified: %s)', async (minify) => {
    const at = write(`forms-${String(minify)}`, FILES)
    const node = spawnSync(process.execPath, ['--no-warnings', join(at, 'app.mjs')], { encoding: 'utf8' })
    const built = await esbuild.build({ entryPoints: [join(at, 'app.mjs')], absWorkingDir: at, bundle: true, minify, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))] })
    writeFileSync(join(at, 'out.cjs'), `globalThis.self=globalThis;${built.outputFiles[0]?.text ?? ''}`)
    const ran = spawnSync(process.execPath, ['--no-warnings', join(at, 'out.cjs')], { encoding: 'utf8' })
    expect(ran.stderr).toBe('')
    // A page's `path.sep` is Linux's on every system.
    expect(JSON.parse(ran.stdout)).toEqual((JSON.parse(node.stdout) as unknown[]).map((value) => value === sep ? '/' : value))
  }, 60_000)

  it('leaves every other Function and eval as written', async () => {
    for (const source of [
      "new Function('a', 'return a')", "eval('1 + 1')", "new Function('return \"import(x)\"')", "eval('// import(x)')",
      'new Function(code)', "new Function('s', 'return import(' + 's)')", "function f (eval) { eval('import(x)') }",
      "const Function = require('x'); new Function('return import(y)')", "o.eval('import(x)')", "const t = 'import(x)'; eval(t)"
    ]) expect(await rewritten(source), source).toBe(source)
  })

  it('keeps the lines of a template that holds one', async () => {
    const source = "const f = new Function(`\n  return import('./x')\n`)\nthrow 1"
    expect((await rewritten(source)).split('\n')).toHaveLength(source.split('\n').length)
  })
})

describe('a long run of comments between import and what is not its arguments', () => {
  it('is read once', () => {
    const started = Date.now()
    OPENING.lastIndex = 0
    expect(OPENING.exec(`import${'/**/'.repeat(12_500)}x`)).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
