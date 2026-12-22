// The shim's run-time `import()` held to Node's: one scenario, run by a child `node` over a folder on disk and by the
// shim's loader over the same folder as the app's files, the two answers compared. A test file calls `importSides()`
// once at its top.

import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import Module from '../../polyfills/module.js'
import { compileImports } from '../../polyfills/module-hooks.js'
import { IMPORT_FROM_BUNDLE } from '../../polyfills/module-import.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { createRealDiskFs, type RealDiskFs } from './real-disk-fs.js'

type Import = (specifier: unknown, options?: unknown) => Promise<any>

/** `import()` as a bundle's rewrite calls it, with an engine that has no file of its own. */
export const importInShim: Import = async (specifier, options) => await (Module as unknown as Record<symbol, (native: unknown, specifier: unknown, options?: unknown) => Promise<unknown>>)[IMPORT_FROM_BUNDLE]!(
  async (request: string) => { throw Object.assign(new TypeError(`engine: ${request}`), { code: 'ENGINE' }) }, specifier, options)

/**
 * A scenario's body: an async function of `imp` (`import()`), `at` (the URL of a file of the tree), `register` and
 * `registerHooks`, returning what a program saw.
 */
export interface Scenario {
  readonly files: Record<string, string | Uint8Array>
  readonly body: string
}

export function importSides (): { compare: (scenario: Scenario) => Promise<unknown> } {
  let disk: RealDiskFs
  let count = 0

  beforeAll(async () => {
    disk = await createRealDiskFs()
    ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
  })

  afterAll(async () => {
    delete (globalThis as { orivon?: Orivon }).orivon
    rmSync(disk.root, { recursive: true, force: true })
  })

  async function compare ({ files, body }: Scenario): Promise<unknown> {
    count += 1
    const folder = `case${count}`
    const root = join(disk.root, folder)
    mkdirSync(root, { recursive: true })
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    const wrapped = `async (imp, at, register, registerHooks) => {\n${body}\n}`
    writeFileSync(join(root, 'scenario.mjs'), [
      "import { register, registerHooks } from 'node:module'",
      'const at = (name) => new URL(name, import.meta.url).href',
      'const imp = (specifier, options) => import(specifier, options)',
      `const answer = await (${wrapped})(imp, at, register, registerHooks)`,
      'process.stdout.write(JSON.stringify(answer))'
    ].join('\n'))
    const node = execFileSync(process.execPath, ['--no-warnings', join(root, 'scenario.mjs')], { encoding: 'utf8', cwd: root })

    const run = new Function(`return ${wrapped}`)() as (...args: unknown[]) => Promise<unknown>
    const at = (name: string): string => new URL(name, `file://${VIRTUAL_ROOT}/${folder}/scenario.mjs`).href
    const surface = Module as unknown as { register: unknown, registerHooks: unknown }
    // The scenario's import() is that of the file it is written in on both sides.
    const asFile = compileImports.from!(`${VIRTUAL_ROOT}/${folder}/scenario.mjs`)
    const shim = await run(asFile, at, surface.register, surface.registerHooks)

    // Each side's folder, as a URL and as a path, reads `<root>`, and what follows it is written with `/`. Node names
    // the folder behind a linked one (macOS's temporary folder), and on Windows writes a path with backslashes.
    const scrub = (text: string, url: string, path: string): unknown => JSON.parse(text.split(url).join('file://<root>')
      .split(JSON.stringify(path).slice(1, -1)).join('<root>')
      .replace(/<root>[^"' ]*/g, (below) => below.replace(/\\\\/g, '/')))
    const virtual = `${VIRTUAL_ROOT}/${folder}`
    const real = realpathSync(root)
    const seen = scrub(JSON.stringify(shim), `file://${virtual}`, virtual)
    expect(seen).toEqual(scrub(node, pathToFileURL(real).href, real))
    return seen
  }

  return { compare }
}
