// Only the smoke's own judgement is tested here: it installs from the npm registry, so the run itself is
// `npm run smoke:pack`. A check that finds nothing where there is something to find is the failure to prevent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { devDependenciesBeneath, missingExports, noticeProblem, shrinkwrapProblem, unresolvedBuiltins } from '../pack-smoke.mjs'

describe('unresolvedBuiltins', () => {
  it('finds a static import, with or without the node: prefix, and a side-effect import', () => {
    const code = 'import fs from "node:fs";\nimport { join } from "path";\nimport "net";\nexport { x } from \'node:http\';\n'
    expect(unresolvedBuiltins(code)).toEqual(['net', 'node:fs', 'node:http', 'path'])
  })

  it('finds a require and a dynamic import call, as esbuild writes an external one', () => {
    const code = 'var a = __require("child_process");\nvar b = require(\'zlib\');\nconst c = await import("node:os");\n'
    expect(unresolvedBuiltins(code)).toEqual(['child_process', 'node:os', 'zlib'])
  })

  it('leaves alone a package, a relative path, a method named require and a builtin named in a string', () => {
    const code = [
      'import { a } from "buffer/";',
      'import b from "./local.js";',
      'import c from "events/";',
      'loader.require("fs");',
      'var message = "use node:fs for this";'
    ].join('\n')
    expect(unresolvedBuiltins(code)).toEqual([])
  })

  it('finds nothing in a bundle with no import at all', () => {
    expect(unresolvedBuiltins('var x = 1;\nconsole.log(x)\n')).toEqual([])
  })
})

describe('noticeProblem', () => {
  const license = 'MIT License\n\nCopyright (c) 2026 Someone\n\nPermission is hereby granted'
  const notice = '@orivon/shim, MIT License. Copyright (c) 2026 Someone. The full licence text: https://example.test/LICENSE'

  it('accepts a bundle that carries the notice once, as a comment or as a line of esbuild\'s license block', () => {
    expect(noticeProblem(`var x = 1;\n/*! ${notice} */\n`, license)).toBeUndefined()
    expect(noticeProblem(`/*! Bundled license information:\n\n  (*! ${notice} *)\n*/\n`, license)).toBeUndefined()
  })

  it('names a bundle with no notice, and one that repeats it', () => {
    expect(noticeProblem('var x = 1;\n', license)).toBe('the bundle carries the MIT notice 0 times, not once')
    expect(noticeProblem(`/*! ${notice} */\n/*! ${notice} */\n`, license)).toBe('the bundle carries the MIT notice 2 times, not once')
  })

  it('names a notice whose copyright line is not the licence\'s', () => {
    expect(noticeProblem(`/*! ${notice.replace('Someone', 'Another')} */\n`, license)).toBe('the bundle carries the MIT notice 0 times, not once')
  })

  it('refuses a licence with no copyright line, rather than looking for nothing', () => {
    expect(noticeProblem(`/*! ${notice} */\n`, 'MIT License\n')).toBe('the installed LICENSE has no copyright line')
  })
})

describe('shrinkwrapProblem', () => {
  it('names a package that ships npm-shrinkwrap.json', () => {
    expect(shrinkwrapProblem(['LICENSE', 'npm-shrinkwrap.json', 'package.json'])).toBe('the package ships npm-shrinkwrap.json, which npm installs in full, dev dependencies included')
  })

  it('accepts a package whose files hold none, however much else they hold', () => {
    expect(shrinkwrapProblem(['LICENSE', 'package.json', 'src/shim/index.ts'])).toBeUndefined()
    expect(shrinkwrapProblem([])).toBeUndefined()
  })

  it('leaves alone a lockfile that npm never reads from a package, and a shrinkwrap in a subfolder', () => {
    expect(shrinkwrapProblem(['package-lock.json', 'docs/npm-shrinkwrap.json'])).toBeUndefined()
  })
})

describe('devDependenciesBeneath', () => {
  let scratch = ''
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'orivon-dev-beneath-test-')) })
  afterEach(() => { rmSync(scratch, { recursive: true, force: true }) })

  /** Puts a package below the installed shim's own `node_modules`, as npm does when it installs a dependency's whole tree. */
  function installBeneath (name: string): void {
    mkdirSync(join(scratch, 'node_modules', name), { recursive: true })
    writeFileSync(join(scratch, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  }
  const manifest = {
    dependencies: { events: '^3' },
    optionalDependencies: { fsevents: '^2' },
    devDependencies: { vitest: '^4', '@types/node': '^24', typescript: '^7', events: '^3' }
  }

  it('finds nothing when the shim has no node_modules of its own', () => {
    expect(devDependenciesBeneath(scratch, manifest)).toEqual([])
  })

  it('names each development dependency installed beneath the shim, scoped ones included', () => {
    installBeneath('vitest')
    installBeneath('@types/node')
    expect(devDependenciesBeneath(scratch, manifest)).toEqual(['vitest', '@types/node'])
  })

  it('leaves alone a package the shim needs at run time, even when it is also a development dependency', () => {
    installBeneath('events')
    installBeneath('fsevents')
    expect(devDependenciesBeneath(scratch, manifest)).toEqual([])
  })

  it('leaves alone a package that is no dependency of the shim at all', () => {
    installBeneath('left-pad')
    expect(devDependenciesBeneath(scratch, manifest)).toEqual([])
  })

  it('finds nothing in a package that declares no devDependencies', () => {
    installBeneath('vitest')
    expect(devDependenciesBeneath(scratch, { dependencies: { events: '^3' } })).toEqual([])
  })
})

describe('missingExports', () => {
  const manifest = {
    name: '@orivon/shim',
    exports: {
      '.': { types: './src/shim/bundler/index.d.ts', default: './src/shim/bundler/index.js' },
      './node/*': { types: './dist/types/*.d.ts', import: './dist/node/*.js', require: './dist/cjs/*.cjs' },
      './electron': { browser: './dist/electron/index.js', node: './dist/ssr/electron.cjs' },
      './aliases': './dist/aliases.json',
      './*.js': './src/shim/*.ts'
    }
  }
  const aliases = { schema: 1, modules: { fs: '@orivon/shim/node/fs', 'node:fs/promises': '@orivon/shim/node/fs/promises', electron: '@orivon/shim/electron' }, unmapped: [] }
  const complete = [
    'dist/types/fs.d.ts', 'dist/node/fs.js', 'dist/cjs/fs.cjs',
    'dist/types/fs/promises.d.ts', 'dist/node/fs/promises.js', 'dist/cjs/fs/promises.cjs',
    'dist/electron/index.js', 'dist/ssr/electron.cjs', 'dist/aliases.json'
  ]

  it('accepts a package that holds the file of every dist/ export, each module of the alias table under each condition', () => {
    expect(missingExports(manifest, aliases, complete)).toEqual([])
  })

  it('names each export whose file the package does not hold', () => {
    expect(missingExports(manifest, aliases, complete.filter((path) => path !== 'dist/cjs/fs/promises.cjs' && path !== 'dist/ssr/electron.cjs'))).toEqual([
      './node/fs/promises (require): dist/cjs/fs/promises.cjs',
      './electron (node): dist/ssr/electron.cjs'
    ])
  })

  it('leaves the source exports to the package\'s files list, which ships src/ whole', () => {
    expect(missingExports({ exports: { './*.js': './src/shim/*.ts', '.': './src/shim/bundler/index.js' } }, aliases, [])).toEqual([])
  })
})
