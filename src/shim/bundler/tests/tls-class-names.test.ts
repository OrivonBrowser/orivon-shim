// What `tls` and `https` export keeps Node's names in a bundle built through the plugin, which does not ask esbuild to
// keep names: two modules that each declare `Server` come out as `_Server` and `Server4`. One program is bundled plain
// and minified, imported in this process, and its names compared with Node's own modules run beside it.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import tls from 'tls'
import https from 'https'
const realTls = process.getBuiltinModule('node:tls')
const realHttps = process.getBuiltinModule('node:https')

function names (api, real) {
  return Object.fromEntries(Object.keys(real).filter((key) => typeof real[key] === 'function' && typeof api[key] === 'function' && key !== 'getCiphers').sort().map((key) => [key, api[key].name]))
}
export const shim = () => ({ tls: names(tls, realTls), https: names(https, realHttps) })
// Node's getCiphers has no name of its own, and is left out.
export const node = () => ({ tls: names(realTls, tls), https: names(realHttps, https) })
`

type Names = Record<'tls' | 'https', Record<string, string>>
type Program = { shim: () => Names, node: () => Names }

let dir = ''
const programs = new Map<boolean, Program>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-tls-names-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, `bundle-${String(minify)}.mjs`)
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    programs.set(minify, await import(/* @vite-ignore */ pathToFileURL(bundle).href) as Program)
  }
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each([false, true])('tls and https in a bundle built through the plugin (minified: %s)', (minify) => {
  it('exports its classes and functions under the names Node gives them', () => {
    const program = programs.get(minify)
    if (program === undefined) throw new Error('the program was not built')
    const shim = program.shim()
    expect(shim).toEqual(program.node())
    expect(shim.tls).toMatchObject({ TLSSocket: 'TLSSocket', Server: 'Server' })
    expect(shim.https).toMatchObject({ Server: 'Server' })
  })
})
