// The package as npm lays it out in a consumer: `node_modules/@orivon/shim/` holding the shipped files, and every
// package the shim depends on hoisted up beside it. The plugin's tests build their "installed" cases on it.

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What a hook that calls `installShim` may take: it copies the shim and its packages, thousands of small files, which a Windows runner under load writes in tens of seconds. */
export const INSTALL_TIMEOUT = 120_000

/** This repository's root. */
export const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

/** The directory of each package `orivon.shimPackages` names and the packages those depend on, found the way Node finds them. */
export function shimDependencyDirs (root: string): string[] {
  const found = new Set<string>()
  const find = (name: string, from: string): string | undefined => {
    for (let at = from; ; at = dirname(at)) {
      const candidate = join(at, 'node_modules', name)
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
      if (dirname(at) === at) return undefined
    }
  }
  const visit = (names: readonly string[], from: string): void => {
    for (const name of names) {
      const at = find(name, from)
      if (at === undefined || found.has(at)) continue
      found.add(at)
      visit(Object.keys((JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { dependencies?: object }).dependencies ?? {}), at)
    }
  }
  visit((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { orivon: { shimPackages: string[] } }).orivon.shimPackages, root)
  return [...found]
}

/**
 * Lays the shipped package (its package.json and `src/` without the tests) out under `consumer/node_modules/` with the
 * shim's dependencies beside it, and links `esbuildPackage`, which is the port's own. Returns the installed package's directory.
 */
export function installShim (consumer: string, esbuildPackage: string): string {
  const modules = join(consumer, 'node_modules')
  const shim = join(modules, '@orivon', 'shim')
  mkdirSync(shim, { recursive: true })
  writeFileSync(join(shim, 'package.json'), readFileSync(join(REPOSITORY_ROOT, 'package.json')))
  cpSync(join(REPOSITORY_ROOT, 'src'), join(shim, 'src'), { recursive: true, filter: (source) => basename(source) !== 'tests' })
  for (const packageDir of shimDependencyDirs(REPOSITORY_ROOT)) {
    const relative = packageDir.slice(join(REPOSITORY_ROOT, 'node_modules').length + 1)
    if (relative.includes('node_modules')) continue // nested below a package that is copied whole
    cpSync(packageDir, join(modules, relative), { recursive: true })
  }
  symlinkSync(esbuildPackage, join(modules, 'esbuild'), 'junction')
  return shim
}
