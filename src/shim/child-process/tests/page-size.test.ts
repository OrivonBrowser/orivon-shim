// What `child_process` brings into every page: a program's kernel runs in a Worker, from a script that is text to the page,
// so none of its modules may be reached from here.

import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { expect, it } from 'vitest'

it('holds none of the kernel of a WASIX program', async () => {
  const { metafile } = await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../index.ts', import.meta.url))],
    bundle: true, write: false, metafile: true, format: 'esm', packages: 'external', logLevel: 'silent'
  })
  const inputs = Object.keys(metafile.inputs)
  expect(inputs.some((input) => input.endsWith('src/shim/child-process/in-page.ts'))).toBe(true)
  expect(inputs.filter((input) => /wasix\/kernel\/(?:kernel|calls\/|vfs\/)|worker\/wasix-(?:held|family)/.test(input))).toEqual([])
})
