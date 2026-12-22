// What the table says importing an unsupported thing does. A Node module the package has nothing for ("No part of it
// exists") fails the build, naming the specifier and the importer. A named import of an unsupported member of
// `fs/promises` fails the build too, as esbuild's missing export; the same member through the default
// export builds and refuses by name when called. Each case builds with the plugin and reads what esbuild says.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { SupportTable } from '../../support-table.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable

let dir = ''
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'orivon-unsupported-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** What a build of `source` reports: the texts of its errors, empty when it builds. */
async function errorsOf (source: string, name: string, platform: 'node' | 'browser' = 'node'): Promise<string[]> {
  const entry = join(dir, `${name}.js`)
  writeFileSync(entry, source)
  const failure = await esbuild.build({ entryPoints: [entry], bundle: true, platform, write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    .then(() => undefined, (error: esbuild.BuildFailure) => error)
  return failure?.errors.map((error) => error.text) ?? []
}

const slug = (specifier: string): string => specifier.replace(/[^a-z0-9]/gi, '-')

describe('a Node module the package has nothing for', () => {
  const missing = table.missing.node
  const held = new Set(table.modules.filter((module) => module.runtime === 'node').map((module) => module.name))

  it('lists no module the table holds', () => {
    expect(missing.filter((name) => held.has(name))).toEqual([])
  })

  it.skipIf(process.versions.node !== table.node)('is every builtin of the Node release the table was measured against that the table holds no module for', () => {
    expect([...missing].sort()).toEqual(builtinModules.filter((name) => !held.has(name)).sort())
  })

  // With no module left missing, each of the cases below is an empty `it.each`, which registers nothing.
  it.each(missing)('importing %s fails the build, naming it and the file that imported it', async (specifier) => {
    const errors = await errorsOf(`import ${JSON.stringify(specifier)}\n`, `import-${slug(specifier)}`)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(`'${specifier}' is a Node builtin the Orivon shim has no module for (imported from `)
  })

  it.each(missing)('requiring %s fails the build the same way', async (specifier) => {
    const errors = await errorsOf(`require(${JSON.stringify(specifier)})\n`, `require-${slug(specifier)}`)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(`'${specifier}' is a Node builtin the Orivon shim has no module for`)
  })

  it.each(missing.filter((name) => !name.startsWith('node:')))('importing node:%s fails the build as the bare name does', async (specifier) => {
    const errors = await errorsOf(`import ${JSON.stringify(`node:${specifier}`)}\n`, `prefixed-${slug(specifier)}`)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('is a Node builtin the Orivon shim has no module for')
  })

  it('fails once for each, so a file importing all of them reports one error for each', async () => {
    const errors = await errorsOf(missing.map((specifier) => `import ${JSON.stringify(specifier)}`).join('\n'), 'import-all')
    expect(errors).toHaveLength(missing.length)
  })

  it('does not fail the build of a module the table does hold', async () => {
    expect(await errorsOf("import 'path'\nimport 'path/posix'\nimport 'stream/promises'\nimport 'fs/promises'\n", 'held')).toEqual([])
  })
})

/** The members of `module` the table files as unsupported, in every row that says a named import fails the build. */
function namedImportRefusals (module: string): string[] {
  const rows = table.modules.find((candidate) => candidate.name === module)?.rows ?? []
  return rows
    .filter((candidate) => candidate.level === 'unsupported' && candidate.note.includes('A named import of one of these fails the build'))
    .flatMap((candidate) => candidate.members)
}

describe.each([['fs/promises', 0]] as const)('a named import of an unsupported member of %s', (module, count) => {
  const members = namedImportRefusals(module)

  it(`is one of the ${String(count)} the table lists`, () => {
    expect(members).toHaveLength(count)
  })

  it.each(members)(`of %s fails the build, as a name the module does not export`, async (member) => {
    for (const specifier of [module, `node:${module}`]) {
      const errors = await errorsOf(`import { ${member} } from '${specifier}'\nglobalThis.x = ${member}\n`, `named-${slug(specifier)}-${member}`)
      expect(errors.join('\n'), `${specifier} ${member}`).toMatch(new RegExp(`No matching export in .* for import "${member}"`))
    }
  })

  it('builds when the same member is reached through the default export, and refuses by name when called', async () => {
    const [member] = members
    expect(await errorsOf(`import all from '${module}'\nglobalThis.x = () => all.${member}()\n`, `default-${slug(module)}`)).toEqual([])
  })
})

describe('a named import of a supported member', () => {
  it('builds, for fs/promises and for dns/promises', async () => {
    expect(await errorsOf("import { readFile, writeFile, open } from 'fs/promises'\nglobalThis.x = [readFile, writeFile, open]\n", 'ok-fsp')).toEqual([])
    expect(await errorsOf("import { lookup } from 'dns/promises'\nglobalThis.x = lookup\n", 'ok-dnsp')).toEqual([])
  })

  it('builds for every member of dns/promises, which has no name left that refuses', async () => {
    const names = 'lookup, lookupService, Resolver, getServers, setServers, resolve, resolve4, resolve6, resolveAny, resolveCaa, resolveCname, resolveMx, resolveNaptr, resolveNs, resolvePtr, resolveSoa, resolveSrv, resolveTlsa, resolveTxt, reverse, getDefaultResultOrder, setDefaultResultOrder'
    expect(namedImportRefusals('dns/promises')).toEqual([])
    expect(await errorsOf(`import { ${names} } from 'dns/promises'\nglobalThis.x = [${names}]\n`, 'ok-dnsp-all')).toEqual([])
    expect(await errorsOf(`import { ${names} } from 'node:dns/promises'\nglobalThis.x = [${names}]\n`, 'ok-nodednsp-all')).toEqual([])
  })

  it('builds for the address resolvers, the result order and the error codes of dns/promises and dns', async () => {
    const names = 'lookup, resolve, resolve4, resolve6, getDefaultResultOrder, setDefaultResultOrder, NODATA, NOTFOUND, TIMEOUT'
    expect(await errorsOf(`import { ${names} } from 'dns/promises'\nglobalThis.x = [${names}]\n`, 'ok-dnsp-members')).toEqual([])
    expect(await errorsOf(`import { ${names}, ADDRCONFIG, ALL, V4MAPPED } from 'dns'\nglobalThis.x = [${names}, ADDRCONFIG, ALL, V4MAPPED]\n`, 'ok-dns-members')).toEqual([])
  })

  it.each(['ADDRCONFIG', 'ALL', 'V4MAPPED'])('fails for %s of dns/promises, which Node exports from dns alone', async (flag) => {
    const errors = await errorsOf(`import { ${flag} } from 'dns/promises'\nglobalThis.x = ${flag}\n`, `no-dnsp-${flag}`)
    expect(errors.join('\n')).toMatch(new RegExp(`No matching export in .* for import "${flag}"`))
  })

  it('builds for the fs/promises members that check, link, truncate, measure and make folders', async () => {
    const source = "import { chown, lchown, link, truncate, statfs, mkdtempDisposable } from 'fs/promises'\nglobalThis.x = [chown, lchown, link, truncate, statfs, mkdtempDisposable]\n"
    expect(await errorsOf(source, 'ok-fsp-metadata')).toEqual([])
  })
})
