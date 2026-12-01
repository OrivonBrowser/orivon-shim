// Every bundle that holds a file of this package carries the MIT notice once: the licence asks for its copyright and
// permission notice in every copy or substantial portion, and a port bundles the shim's code into its app. The plugin
// appends the notice, a legal comment, to each of the package's own TypeScript files; esbuild writes identical legal
// comments once, at the end of the bundle by default and in a `.LEGAL.txt` beside it with `legalComments: 'external'`.
// A bundle with none of the package's code carries none. Both layouts are built in a child Node, as a port builds.
// esbuild lays a legal comment out by where its file lives: as written for a file of a checkout, and as a line of its
// "Bundled license information" block, its `*/` turned into `*)`, below node_modules. So the notice is looked for by
// its text, not by its delimiters.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { INSTALL_TIMEOUT, installShim, REPOSITORY_ROOT } from './installed-layout.js'

const ESBUILD = fileURLToPath(import.meta.resolve('esbuild'))
const copyright = /^Copyright .+$/m.exec(readFileSync(join(REPOSITORY_ROOT, 'LICENSE'), 'utf8'))?.[0]
/** The text of the notice, its copyright line taken from LICENSE. */
const NOTICE = `@orivon/shim, MIT License. ${copyright ?? 'LICENSE has no copyright line'}. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE`

type LegalComments = 'default' | 'external'
interface Counts { js: number, legal: number }
type Table = Record<string, Record<LegalComments, Counts>>

let dir = ''
let consumer = ''
let shim = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-notice-'))
  consumer = join(dir, 'consumer')
  shim = installShim(consumer, dirname(dirname(ESBUILD)))
  mkdirSync(join(dir, 'checkout', 'src'), { recursive: true })
  mkdirSync(join(consumer, 'src'), { recursive: true })
  writeFileSync(join(dir, 'probe.mjs'), `
    import { readFileSync } from 'node:fs'
    const { esbuild, plugin, cwd, cases, notice } = JSON.parse(process.argv[2])
    const { build } = await import(esbuild)
    const { orivonShimPlugin } = await import(plugin)
    const count = (text) => text.split(notice).length - 1
    const table = {}
    for (const [name, entry] of Object.entries(cases)) {
      table[name] = {}
      for (const legalComments of ['default', 'external']) {
        const built = await build({
          entryPoints: [entry], absWorkingDir: cwd, outdir: 'out', bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
          ...(legalComments === 'default' ? {} : { legalComments }), plugins: [orivonShimPlugin()]
        })
        const counts = { js: 0, legal: 0 }
        for (const file of built.outputFiles) counts[file.path.endsWith('.LEGAL.txt') ? 'legal' : 'js'] += count(file.text)
        table[name][legalComments] = counts
      }
    }
    process.stdout.write(JSON.stringify(table))
  `)
}, INSTALL_TIMEOUT)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/**
 * Bundles each entry of `cases` with the plugin of the checkout or of the installed layout, under esbuild's default
 * `legalComments` and under `external`, and counts the notice in the bundle and in its `.LEGAL.txt`.
 */
function noticeTable (layout: 'checkout' | 'installed', cases: Record<string, string>): Table {
  const root = layout === 'checkout' ? REPOSITORY_ROOT : consumer
  const plugin = join(layout === 'checkout' ? REPOSITORY_ROOT : shim, 'src', 'shim', 'bundler', 'index.js')
  const run = spawnSync(process.execPath, [join(dir, 'probe.mjs'), JSON.stringify({ esbuild: pathToFileURL(ESBUILD).href, plugin: pathToFileURL(plugin).href, cwd: root, cases, notice: NOTICE })], {
    encoding: 'utf8', cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }
  })
  expect(run.status, run.stderr).toBe(0)
  return JSON.parse(run.stdout) as Table
}

/** Writes an entry that imports `specifier` and returns its path. */
function entryFor (base: string, name: string, specifier: string): string {
  const file = join(base, `${name}.js`)
  writeFileSync(file, `import * as probe from ${JSON.stringify(specifier)}\nglobalThis.probe = probe\n`)
  return file
}

const ONCE: Record<LegalComments, Counts> = { default: { js: 1, legal: 0 }, external: { js: 0, legal: 1 } }
const NONE: Record<LegalComments, Counts> = { default: { js: 0, legal: 0 }, external: { js: 0, legal: 0 } }

describe.each(['checkout', 'installed'] as const)('the MIT notice in a bundle, %s', (layout) => {
  let table: Table = {}

  beforeAll(() => {
    const base = layout === 'checkout' ? join(dir, 'checkout') : consumer
    // The port's own TypeScript, in a folder named src as the package's own is.
    writeFileSync(join(base, 'src', 'app.ts'), 'export const answer: number = 42\n')
    // A file of the package that esbuild resolves itself: a path in a checkout, the `exports` map of the installed package.
    const direct = layout === 'checkout' ? join(REPOSITORY_ROOT, 'src', 'shim', 'virtual-root.ts') : '@orivon/shim/virtual-root.js'
    writeFileSync(join(base, 'own.js'), "import { answer } from './src/app.ts'\nglobalThis.answer = answer\n")
    table = noticeTable(layout, {
      // Files the plugin resolves from its table, from its own sqlite names, and an electron module: no tsconfig.json compile for these.
      table: entryFor(base, 'table', 'node:fs'),
      sqlite: entryFor(base, 'sqlite', 'orivon-node-shim/sqlite-ready'),
      electron: entryFor(base, 'electron', 'electron'),
      direct: entryFor(base, 'direct', direct),
      own: join(base, 'own.js')
    })
  }, 180_000)

  it.each(['table', 'sqlite', 'electron', 'direct'])('writes it once for a bundle of the shim: %s, by default and in a .LEGAL.txt', (name) => {
    expect(table[name]).toEqual(ONCE)
  })

  it('writes none for a bundle with no code of the shim, the port\'s own TypeScript in a folder named src included', () => {
    expect(table['own']).toEqual(NONE)
  })
})

it('finds the copyright line the notice repeats in LICENSE', () => {
  expect(copyright).toMatch(/^Copyright \(c\) \d{4} \S/)
})
