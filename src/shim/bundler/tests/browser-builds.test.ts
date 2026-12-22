// A page bundle of a Node program says which packages gave their browser build.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-browser-builds-')))
  const both = { 'by-field': { main: 'node.js', browser: './browser.js' }, 'by-exports': { exports: { '.': { browser: './browser.js', default: './node.js' } } } }
  for (const [name, manifest] of Object.entries(both)) {
    file(`node_modules/${name}/package.json`, JSON.stringify({ name, ...manifest }))
    file(`node_modules/${name}/node.js`, 'module.exports = 1\n')
    file(`node_modules/${name}/browser.js`, 'module.exports = 2\n')
  }
  file('program.js', "const fs = require('node:fs')\nglobalThis.out = [fs, require('by-field'), require('by-exports')]\n")
  file('page.js', "globalThis.out = [require('events'), require('by-field')]\n")
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

async function warnings (entry: string, options: ShimPluginOptions = {}): Promise<string[]> {
  const result = await esbuild.build({ entryPoints: [entry], absWorkingDir: root, bundle: true, format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin(options)] })
  return result.warnings.map((warning) => warning.text)
}

describe('browser builds in a Node program', () => {
  it('warns once, naming each package and the cure', async () => {
    expect(await warnings('program.js')).toEqual(["by-exports, by-field: their browser builds are in this bundle; pass builds: 'node' to orivonShimPlugin to take the Node ones"])
  })

  it('says nothing where builds is set, or the program imports no system built-in', async () => {
    expect(await warnings('program.js', { builds: 'browser' })).toEqual([])
    expect(await warnings('program.js', { builds: 'node' })).toEqual([])
    expect(await warnings('page.js')).toEqual([])
  })
})
