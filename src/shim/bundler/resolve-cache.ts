// esbuild makes a new resolver for each `build.resolve` a plugin calls, which lists the folders and parses every
// tsconfig.json above the importer again. In a large app that is most of the time of a build, so the plugin asks once
// for each thing an answer depends on, and not at all where the installed packages show no answer would matter.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { builtinModules } from 'node:module'
import type { PluginBuild, ResolveOptions, ResolveResult } from 'esbuild'
import { packageLook } from './package-look.ts'

const BUILTINS = new Set(builtinModules)
const URL_OR_QUERY = /^[a-z][a-z0-9+.-]+:|\?/i
const ASKED_WITH = new Set(['kind', 'resolveDir', 'importer', 'namespace', 'pluginData'])

/** Whether some file a request can go to passes `test`; true wherever only esbuild can tell. */
export type MayReach = (request: string, importer: string, resolveDir: string, test: (file: string) => boolean) => boolean

/**
 * `build` with a `resolve` that keeps its answers for the length of one build, and `mayReach`. `ownName` says which
 * names the plugin's own hooks answer whoever imports them, and `replaces` the packages a build answers with modules of its
 * own: such a module may import the very package it stands for, so there the importer is part of the question.
 */
export function askLess (build: PluginBuild, ownName: (request: string) => boolean, replaces: (request: string) => boolean, shimTree: (file: string) => boolean): { readonly build: PluginBuild, readonly mayReach: MayReach } {
  const plugins = build.initialOptions.plugins ?? []
  // A plugin after this one answers what this one declines, maybe by who imports: then everything is asked as written.
  const followed = plugins.findLastIndex((plugin) => plugin.name === 'orivon-shim') !== plugins.length - 1 || plugins.length === 0
  let look = packageLook(build.initialOptions)
  const answers = new Map<string, Promise<ResolveResult>>()
  build.onStart(() => {
    answers.clear()
    look = packageLook(build.initialOptions)
  })

  /** A request whose answer, or what a hook records of it, is the importer's own. */
  const personal = (request: string, importer: string): boolean =>
    followed || replaces(request) || URL_OR_QUERY.test(request) || BUILTINS.has(request) || request.endsWith('.node') || request === 'require-addon' || shimTree(importer)

  /** What the answer depends on, beside the request, the kind and the mark of the step that asks. */
  const dependsOn = (request: string, options: ResolveOptions): string => {
    const importer = options.importer ?? ''
    const dir = options.resolveDir ?? ''
    const namespace = options.namespace ?? ''
    if (personal(request, importer) || dir === '' || options.kind === 'entry-point') return `file\0${namespace}\0${dir}\0${importer}`
    if (/^(?:\.|\/|[A-Za-z]:)/.test(request)) return `folder\0${namespace}\0${dir}`
    if (ownName(request)) return `own\0${namespace}`
    const packages = look.packagesFor(request, dir)
    return packages === undefined ? `folder\0${namespace}\0${dir}` : `packages\0${namespace}\0${packages.join('\0')}`
  }

  const resolve = async (request: string, options?: ResolveOptions): Promise<ResolveResult> => {
    const mark: unknown = options?.pluginData
    if (options === undefined || (mark !== undefined && typeof mark !== 'string') || Object.keys(options).some((name) => !ASKED_WITH.has(name))) return await build.resolve(request, options)
    const key = `${options.kind}\0${mark ?? ''}\0${request}\0${dependsOn(request, options)}`
    let answer = answers.get(key)
    if (answer === undefined) answers.set(key, answer = build.resolve(request, options))
    return await answer
  }

  const mayReach: MayReach = (request, importer, resolveDir, test) =>
    personal(request, importer) || resolveDir === '' || ownName(request) || look.mayReach(request, resolveDir, test)

  return { build: { ...build, resolve }, mayReach }
}
