// The package under esbuild with no plugin (support/dist-bundlers.ts), and the Electron module under each condition.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build as esbuild } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { aliases, describeOnlyAliases, project, setUpProject } from './support/dist-bundlers.js'

setUpProject()
describeOnlyAliases('esbuild')

describe('the Electron module under each condition', () => {
  it('is the page\'s Electron module for a browser build and the server stub for a Node one', async () => {
    const page = join(project, 'electron-page.js')
    writeFileSync(page, "import { app } from 'electron'\nexport const kind = typeof app\n")
    for (const [platform, file] of [['browser', 'dist/electron/index.js'], ['node', 'dist/ssr/electron.cjs']] as const) {
      const built = await esbuild({ entryPoints: [page], bundle: true, write: false, format: 'esm', platform, alias: aliases, absWorkingDir: project, metafile: true, logLevel: 'silent' })
      expect(Object.keys(built.metafile.inputs), platform).toContain(`node_modules/orivon-shim/${file}`)
    }
  })
})
