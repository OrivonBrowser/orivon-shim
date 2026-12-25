// What `tls` and `https` export keeps Node's names in a bundle built through the plugin, which does not ask esbuild to
// keep names: two modules that each declare `Server` come out as `_Server` and `Server4`. One program is bundled plain
// (tls-class-names.test.ts) and minified (tls-class-names-minified.test.ts), run in a Node of its own, and its names
// compared with Node's own modules run beside it. A file each, and the test's process loads neither: the runner would
// read a bundle of this size as a source of its own, in more than a gigabyte.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
const shim = () => ({ tls: names(tls, realTls), https: names(https, realHttps) })
// Node's getCiphers has no name of its own, and is left out.
const node = () => ({ tls: names(realTls, tls), https: names(realHttps, https) })
process.stdout.write(JSON.stringify({ shim: shim(), node: node() }), () => process.exit(0))
`

type Names = Record<'tls' | 'https', Record<string, string>>

/** Builds the program, `minify` or not, and holds its names to Node's. */
export function describeTlsNames (minify: boolean): void {
  describe(`tls and https in a bundle built through the plugin (minified: ${String(minify)})`, () => {
    let dir = ''
    let said: { readonly shim: Names, readonly node: Names }

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'orivon-tls-names-'))
      const entry = join(dir, 'entry.mjs')
      writeFileSync(entry, PROGRAM)
      const built = await esbuild.build({
        entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
        plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
      })
      const bundle = join(dir, 'bundle.mjs')
      writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
      said = JSON.parse(execFileSync(process.execPath, [bundle], { encoding: 'utf8', timeout: 60_000 })) as typeof said
    }, 120_000)

    afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

    it('exports its classes and functions under the names Node gives them', () => {
      const { shim, node } = said
      expect(Object.keys(node.tls).length).toBeGreaterThan(5)
      expect(shim).toEqual(node)
      expect(shim.tls).toMatchObject({ TLSSocket: 'TLSSocket', Server: 'Server' })
      expect(shim.https).toMatchObject({ Server: 'Server' })
    })
  })
}
