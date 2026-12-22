// The wrapper that gives an ES module a default export writes no path of the file into its source, so one spelled with a
// drive letter and backslashes reaches esbuild only as data.

import type { PluginBuild } from 'esbuild'
import { expect, it } from 'vitest'
import { registerNodeDefaultExport } from '../node-default-export.js'

it('imports a module at a Windows-shaped path by a fixed name its own resolver answers', async () => {
  const resolvers: { namespace?: string, answer: (args: unknown) => unknown }[] = []
  let load: ((args: unknown) => unknown) | undefined
  registerNodeDefaultExport({
    initialOptions: {},
    onResolve: ({ namespace }: { namespace?: string }, answer: (args: unknown) => unknown) => { resolvers.push({ ...(namespace === undefined ? {} : { namespace }), answer }) },
    onLoad: (_options: unknown, answer: (args: unknown) => unknown) => { load = answer }
  } as unknown as PluginBuild)
  const file = 'C:\\app\\node_modules\\fflate\\esm\\browser.js'
  const wrapper = load?.({ pluginData: file }) as { contents: string, pluginData: string }
  expect(wrapper.contents).not.toContain('fflate')
  const own = resolvers.find((resolver) => resolver.namespace !== undefined)
  expect(await own?.answer({ pluginData: wrapper.pluginData })).toEqual({ path: file, namespace: 'file' })
})
