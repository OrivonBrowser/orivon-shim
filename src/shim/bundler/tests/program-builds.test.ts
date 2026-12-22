// Which build of a two-build package a bundle takes. The packages are stand-ins laid out as the real ones are
// (axios's `browser` map, node-fetch's `browser` file, agentkeepalive's, ws's `exports`), each naming the build it is.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type ShimPluginOptions } from '../esbuild-plugin.js'

let root: string

function file (path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

function twoBuilds (name: string, packageJson: object): void {
  file(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', ...packageJson }))
  file(`node_modules/${name}/node.js`, `module.exports = '${name}:node'\n`)
  file(`node_modules/${name}/web.js`, `module.exports = '${name}:browser'\n`)
}

const PACKAGES = ['node-fetch', 'agentkeepalive', 'axios', 'ws', 'debug']

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orivon-program-builds-'))
  twoBuilds('node-fetch', { main: 'node.js', browser: './web.js' })
  twoBuilds('agentkeepalive', { main: 'node.js', browser: 'web.js' })
  twoBuilds('axios', { main: 'node.js', exports: { '.': { browser: './web.js', default: './node.js' } } })
  twoBuilds('ws', { main: 'node.js', exports: { '.': { browser: './web.js', require: './node.js' } } })
  twoBuilds('debug', { main: 'node.js', browser: './web.js' })
  // A package asks for all five, so that the program's own files name none of them.
  file('node_modules/asks-for-all/package.json', '{"name":"asks-for-all"}')
  file('node_modules/asks-for-all/index.js', `module.exports = [${PACKAGES.map((name) => `require('${name}')`).join(', ')}]\n`)
  file('node_modules/unicorn-magic/package.json', JSON.stringify({ name: 'unicorn-magic', type: 'module', exports: { '.': { node: { default: './node.js' }, default: { default: './default.js' } } } }))
  file('node_modules/unicorn-magic/node.js', 'export const toPath = (value) => String(value)\n')
  file('node_modules/unicorn-magic/default.js', 'export const delay = () => {}\n')
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** Which build of each package a bundle of `entry`, made for `platform: 'browser'`, holds. */
async function built (entry: string, options: ShimPluginOptions = {}, more: esbuild.BuildOptions = {}): Promise<Record<string, string>> {
  file('app/main.js', `${entry}\nglobalThis.out = require('asks-for-all')\n`)
  const result = await esbuild.build({
    entryPoints: ['app/main.js'], absWorkingDir: root, bundle: true, platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin(options)], ...more
  })
  const text = result.outputFiles?.[0]?.text ?? ''
  return Object.fromEntries(PACKAGES.map((name) => [name, [`${name}:node`, `${name}:browser`].filter((kind) => text.includes(`"${kind}"`)).join()]))
}

const all = (kind: 'node' | 'browser'): Record<string, string> => Object.fromEntries(PACKAGES.map((name) => [name, `${name}:${kind}`]))

describe('which build a package gives', () => {
  it("a page's own bundle keeps the browser builds", async () => {
    expect(await built("const { join } = require('path'); void join")).toEqual(all('browser'))
    // An http import alone is what a browser polyfill's user writes too.
    expect(await built("require('url'); if (globalThis.never) require('http').get('http://example/')")).toEqual(all('browser'))
    // Words in a comment or a string are not the program's.
    expect(await built("// require('child_process')\nglobalThis.note = \"new http.Agent() and require('dgram')\"")).toEqual(all('browser'))
  })

  it.each([
    ['passes an agent', "const https = require('https'); globalThis.never && new https.Agent()"],
    ['takes an agent from a package', "globalThis.never && require('my-proxy-agent')"],
    ['names an httpsAgent', 'globalThis.never && ({ httpsAgent: null })'],
    ['runs a child', "globalThis.never && require('node:child_process')"],
    ['serves', "globalThis.never && require('http').createServer()"],
    ['is a script run by node', '#!/usr/bin/env node']
  ])('a program that %s gets the Node builds', async (_, entry) => {
    file('node_modules/my-proxy-agent/index.js', 'module.exports = 1\n')
    file('node_modules/my-proxy-agent/package.json', '{"name":"my-proxy-agent"}')
    expect(await built(entry.startsWith('#!') ? `${entry}\n` : entry)).toEqual(all('node'))
  })

  it("finds it in a file the entry reaches by a path, not in a package's", async () => {
    file('app/lib/net.ts', "import { Agent } from 'node:https'\nexport const agent = () => new Agent({ agent: 1 })\n")
    expect(await built("require('./lib/net')")).toEqual(all('node'))
    file('node_modules/quiet/package.json', '{"name":"quiet"}')
    file('node_modules/quiet/index.js', "if (globalThis.never) require('child_process')\n")
    expect(await built("require('quiet')")).toEqual(all('browser'))
  })

  it('takes what the options say over what the files say', async () => {
    expect(await built("require('path')", { program: 'node' })).toEqual(all('node'))
    expect(await built("require('path')", { role: 'main' })).toEqual(all('node'))
    expect(await built("globalThis.never && require('dgram')", { program: 'page' })).toEqual(all('browser'))
    expect(await built("globalThis.never && require('dgram')", { role: 'page' })).toEqual(all('browser'))
  })

  it('keeps the format the build asked for', async () => {
    file('app/main.js', "import 'node:child_process'\nexport const answer = 1\n")
    const result = await esbuild.build({
      entryPoints: ['app/main.js'], absWorkingDir: root, bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()]
    })
    expect(result.outputFiles?.[0]?.text).toContain('export {')
  })

  it("gives a page unicorn-magic's whole Node export, which execa asks for toPath", async () => {
    file('app/main.js', "import { toPath } from 'unicorn-magic'\nglobalThis.out = toPath('/a')\n")
    const result = await esbuild.build({ entryPoints: ['app/main.js'], absWorkingDir: root, bundle: true, platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ program: 'page' })] })
    expect(result.errors).toEqual([])
    expect(result.outputFiles?.[0]?.text).not.toContain('delay')
  })
})
