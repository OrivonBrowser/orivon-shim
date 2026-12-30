// The scripts of a page as page-scripts.ts reads them, held to those Vite takes out of the same page, by the same numbers.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pageScripts } from '../page-scripts.js'

const PAGE = `<!doctype html><html><head><title><script type="module">0</script></title>
<style>body { color: red }</style>
<!-- <script type="module">console.log('commented')</script> --!>
<!--><script type="module">console.log('after an empty comment')</script >
<SCRIPT TYPE='module' data-x="a > b">console.log('upper', '</scripts>')</SCRIPT
>
<script type=module src="./own.js"></script>
</head><body style="background: url(data:,)">
<script>const text = '<script type="module">not one</' + 'script>'</script>
<textarea><script type="module">typed</script></textarea>
<script type="module">
console.log('<!-- <script> goes on </script> -->', 'to here')
</script/x>
<script type="module">
console.log('<!-- --!> <script> goes on </script> -->', 'and to here')
</script>
<template><script type="module">console.log('kept')</script></template>
<p title='<script type="module">quoted</script>' data-y=1>a < b</p>
<script type="module" type="text/plain">console.log('last')</script>
</body></html>`

let root = ''
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orivon-page-scripts-')))
  writeFileSync(join(root, 'index.html'), PAGE)
  writeFileSync(join(root, 'own.js'), "console.log('own')\n")
})
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

interface Vite {
  build: (config: object) => Promise<unknown>
  createServer: (config: object) => Promise<{ transformIndexHtml: (url: string, html: string) => Promise<string>, transformRequest: (url: string) => Promise<unknown>, close: () => Promise<void> }>
}

describe.each(['vite', 'vite-8'])('the scripts written in a page, as %s counts them', (module) => {
  const numbered = async (run: (vite: Vite, config: object) => Promise<void>): Promise<Record<string, string>> => {
    const seen: Record<string, string> = {}
    const plugin = {
      name: 'seen',
      enforce: 'pre',
      transform (code: string, id: string) {
        const index = /html-proxy.*index=(\d+)\.js/.exec(id)?.[1]
        if (index !== undefined) seen[index] = code
      }
    }
    const vite = await import(pathToFileURL(join(fileURLToPath(new URL('../../../../node_modules/', import.meta.url)), module, 'dist', 'node', 'index.js')).href) as Vite
    await run(vite, { root, configFile: false, logLevel: 'silent', plugins: [plugin] })
    return seen
  }
  const found = (built: boolean): Record<string, string> => Object.fromEntries([...pageScripts(PAGE, built)].filter(([, text]) => text !== ''))

  it('in a build', async () => {
    const seen = await numbered(async (vite, config) => { await vite.build({ ...config, build: { write: false, minify: false } }) })
    expect(Object.keys(seen)).toHaveLength(6)
    expect(found(true)).toEqual(seen)
  })

  it('in the dev server', async () => {
    const seen = await numbered(async (vite, config) => {
      const server = await vite.createServer({ ...config, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } })
      try {
        const html = await server.transformIndexHtml('/index.html', PAGE)
        for (const [, address] of html.matchAll(/src="([^"]*html-proxy[^"]*)"/g)) await server.transformRequest((address as string).replaceAll('&amp;', '&'))
      } finally {
        await server.close()
      }
    })
    expect(Object.keys(seen)).toHaveLength(6)
    expect(found(false)).toEqual(seen)
  })
})

describe('a page that ends early, or is long', () => {
  it('is read to its end', () => {
    expect([...pageScripts('<script type="module">a', true).values()]).toEqual(['a'])
    for (const text of ['<!-- <script type="module">a</script>', '<script type="module', '<', '</', '<!', '<a b="']) expect(pageScripts(text, true).size, text).toBe(0)
  })

  it.each([' ', '\n', '<', '<!--', '<script ', '<a ', "'", '<!-- <script>'])('takes the time of its length: %j', (part) => {
    const long = part.repeat(Math.ceil(200_000 / part.length))
    const started = performance.now()
    for (const before of ['', '<script', '<script type="module">', '<p a="']) pageScripts(before + long, true)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
