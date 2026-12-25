// The package under webpack 5 (support/dist-bundlers.ts), its Electron module included.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeOnlyAliases, project, setUpProject, webpackBuild } from './support/dist-bundlers.js'

setUpProject()
describeOnlyAliases('webpack 5')

describe('the Electron module', () => {
  it('builds with webpack and no warning of a critical dependency: the import() of a bundle\'s address is left to the browser', async () => {
    const page = join(project, 'electron-page-webpack.js')
    writeFileSync(page, "import { app } from 'electron'\nexport const kind = typeof app\n")
    const stats = await webpackBuild(page, join(project, 'out-webpack-electron'))
    const warnings = (stats.toJson({ all: false, warnings: true }).warnings ?? []).map((warning) => `${warning.moduleName ?? '?'}: ${warning.message}`)
    expect(warnings.filter((warning) => warning.includes('Critical dependency'))).toEqual([])
  }, 120_000)
})
