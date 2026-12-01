// The plugin compiles every `.ts` file of the package with `shimTsconfigRaw`, because esbuild reads no tsconfig.json
// below node_modules and attaches one only to a file its own resolver found. The typechecker reads this repository's
// tsconfig.json, so the two must say the same thing: this fails when tsconfig.json gains, loses or changes an option
// esbuild acts on and the object does not follow.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { shimTsconfigRaw } from '../esbuild-plugin.js'
import { REPOSITORY_ROOT } from './installed-layout.js'

/** The `compilerOptions` esbuild 0.25 reads from a tsconfig.json (internal/resolver/tsconfig_json.go); every other option is for the type checker alone. */
const READ_BY_ESBUILD = [
  'alwaysStrict', 'baseUrl', 'experimentalDecorators', 'importsNotUsedAsValues', 'jsx', 'jsxFactory', 'jsxFragmentFactory',
  'jsxImportSource', 'paths', 'preserveValueImports', 'strict', 'target', 'useDefineForClassFields', 'verbatimModuleSyntax'
]

it('shimTsconfigRaw holds every option of tsconfig.json that esbuild acts on, and nothing else', () => {
  const tsconfig = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'tsconfig.json'), 'utf8')) as { extends?: unknown, compilerOptions: Record<string, unknown> }
  expect(tsconfig.extends, 'an extended config is not read by the plugin').toBeUndefined()
  const read = Object.fromEntries(Object.entries(tsconfig.compilerOptions).filter(([option]) => READ_BY_ESBUILD.includes(option)))
  expect(shimTsconfigRaw.compilerOptions).toEqual(read)
})
