// An `import()` of an address known only at run time (a bundle's URL, a module a Worker is told to load) is the browser's
// to load, so every one under src/ carries the three marks that make Vite, webpack and Turbopack leave it alone. Without
// them Turbopack stops the build of a Next page that imports `electron`, and webpack warns of a critical dependency.
// An `import()` of a string a bundler can read stays as it is, and the tests (the tests/ folders), which run in Node
// and are never in a site's bundle, are not read. No other call in src/ is left out of the rule.

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { IGNORE_MARKS, runTimeImports, runTimeImportsOf } from './support/run-time-imports.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const MARKED = `import(/* ${IGNORE_MARKS[0]} */ /* ${IGNORE_MARKS[1]} */ /* ${IGNORE_MARKS[2]} */ address)`

/** The shipped sources under `directory`: every `.ts` file but a test, its support, and a declaration. */
function sources (directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'tests' || entry.name === 'node_modules' ? [] : sources(full)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : []
  })
}

describe('the scan', () => {
  it('reads an address given at run time, and names each mark the call lacks', () => {
    expect(runTimeImports('await import(address)')).toEqual([{ address: 'address', missing: [...IGNORE_MARKS] }])
    expect(runTimeImports('await import(/* @vite-ignore */ address)')[0]!.missing).toEqual(['webpackIgnore: true', 'turbopackIgnore: true'])
    expect(runTimeImports('await import(/* webpackIgnore: true */ /* @vite-ignore */ address)')[0]!.missing).toEqual(['turbopackIgnore: true'])
    expect(runTimeImports('await import(\n  /* @vite-ignore */\n  address\n)')[0]!.address).toBe('address')
  })

  it('takes a call with the three marks, in any order, as written', () => {
    expect(runTimeImports(`await ${MARKED}`)).toEqual([{ address: 'address', missing: [] }])
    expect(runTimeImports('await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ /* @vite-ignore */ a + b)')[0]!.missing).toEqual([])
  })

  it('leaves a literal to the bundler, which follows it: a quoted string, and a template with nothing to fill in', () => {
    expect(runTimeImports('import(\'./a.js\'); import("./b.js"); import(`./c.js`); import( /* webpackChunkName: "d" */ \'./d.js\')')).toEqual([])
    expect(runTimeImports('import(`./${name}.js`)')).toHaveLength(1)
  })

  it('reads no call in a method that is named import, and reads one that is spread', () => {
    expect(runTimeImports('await linker.import(address)')).toEqual([])
    expect(runTimeImports('[...import(address)]')).toHaveLength(1)
  })

  it('reads no call in a comment or an empty one, in TypeScript source', async () => {
    const source = '// `import(url)` loads it\n/** A call in a doc comment: `import(address)`. */\nexport const load = async (address: string): Promise<unknown> => await import(/* @vite-ignore */ address)\n'
    expect(await runTimeImportsOf(source)).toEqual([{ address: 'address', missing: ['webpackIgnore: true', 'turbopackIgnore: true'] }])
    expect(runTimeImports('the `import()` of a file')).toEqual([])
  })
})

describe('src/', () => {
  it('has no import() of an address known only at run time without the three marks', async () => {
    const calls = new Map<string, number>()
    const unmarked: string[] = []
    for (const file of sources(join(ROOT, 'src'))) {
      const name = relative(ROOT, file).split('\\').join('/')
      const found = await runTimeImportsOf(readFileSync(file, 'utf8'))
      if (found.length > 0) calls.set(name, found.length)
      for (const call of found.filter((candidate) => candidate.missing.length > 0)) unmarked.push(`${name}: import(${call.address}) lacks ${call.missing.join(', ')}`)
    }
    // The scan reads the calls it is about: the Electron module's, and each Worker's.
    expect([...calls.keys()]).toEqual(expect.arrayContaining(['src/shim-electron/page-hold.ts', 'src/shim/worker/runtime.ts', 'src/shim/worker/runtime-spawn.ts', 'src/shim/child-process/utility-worker.ts']))
    expect(unmarked).toEqual([])
  }, 60_000)
})
