// Only the smoke's own judgement is tested here: it installs from the npm registry, so the run itself is
// `npm run smoke:pack`. A check that finds nothing where there is something to find is the failure to prevent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noticeProblem, shrinkwrapMismatches, unresolvedBuiltins } from '../pack-smoke.mjs'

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

describe('shrinkwrapMismatches', () => {
  let scratch = ''
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'orivon-shrinkwrap-test-')) })
  afterEach(() => { rmSync(scratch, { recursive: true, force: true }) })

  /** Writes a package at `path` below the scratch project's root. */
  function install (path: string, name: string, version: string, dependencies: Record<string, string> = {}, optionalDependencies: Record<string, string> = {}): void {
    mkdirSync(join(scratch, path), { recursive: true })
    writeFileSync(join(scratch, path, 'package.json'), JSON.stringify({ name, version, dependencies, optionalDependencies }))
  }
  const shrinkwrap = (packages: Record<string, { version: string, optional?: boolean }>): { packages: Record<string, { version: string, optional?: boolean }> } => ({ packages: { '': { version: '0.1.0' }, ...packages } })
  const shim = 'node_modules/@orivon/shim'

  it('finds nothing when every package reached is at the shrinkwrap\'s version, wherever npm put it', () => {
    install(shim, '@orivon/shim', '0.1.0', { a: '^1', c: '^1' })
    // npm hoisted b beside a, where the shrinkwrap had it below a.
    install('node_modules/a', 'a', '1.0.0', { b: '^1' })
    install('node_modules/b', 'b', '1.0.0')
    install('node_modules/c', 'c', '1.0.0')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap({
      'node_modules/a': { version: '1.0.0' }, 'node_modules/a/node_modules/b': { version: '1.0.0' }, 'node_modules/c': { version: '1.0.0' }
    }))).toEqual([])
  })

  it('names a package installed at another version, for the package that asked for it', () => {
    install(shim, '@orivon/shim', '0.1.0', { a: '^1' })
    install('node_modules/a', 'a', '1.0.0', { b: '^1' })
    install('node_modules/b', 'b', '1.2.0')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap({
      'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '1.1.0' }
    }))).toEqual(['b: installed 1.2.0 for a, the shrinkwrap has 1.1.0 (node_modules/b)'])
  })

  it('compares a nested copy with the nested entry, not with the hoisted one', () => {
    install(shim, '@orivon/shim', '0.1.0', { a: '^1', b: '^2' })
    install('node_modules/a', 'a', '1.0.0', { b: '^1' })
    install('node_modules/a/node_modules/b', 'b', '1.0.0')
    install('node_modules/b', 'b', '2.0.0')
    const entries = { 'node_modules/a': { version: '1.0.0' }, 'node_modules/a/node_modules/b': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0' } }
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap(entries))).toEqual([])
    install('node_modules/a/node_modules/b', 'b', '1.0.1')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap(entries))).toEqual(['b: installed 1.0.1 for a, the shrinkwrap has 1.0.0 (node_modules/a/node_modules/b)'])
  })

  it('finds a scoped package below a scoped package', () => {
    install(shim, '@orivon/shim', '0.1.0', { '@s/a': '^1' })
    install('node_modules/@s/a', '@s/a', '1.0.0', { '@s/b': '^1' })
    install('node_modules/@s/b', '@s/b', '1.0.0')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap({
      'node_modules/@s/a': { version: '1.0.0' }, 'node_modules/@s/a/node_modules/@s/b': { version: '1.1.0' }
    }))).toEqual(['@s/b: installed 1.0.0 for @s/a, the shrinkwrap has 1.1.0 (node_modules/@s/a/node_modules/@s/b)'])
  })

  it('lets an optional package be absent, and not a required one, or one the shrinkwrap lacks', () => {
    install(shim, '@orivon/shim', '0.1.0', { a: '^1', b: '^1' }, { fsevents: '^2' })
    install('node_modules/a', 'a', '1.0.0')
    install('node_modules/b', 'b', '1.0.0')
    const entries = { 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '1.0.0' }, 'node_modules/fsevents': { version: '2.0.0', optional: true } }
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap(entries))).toEqual([])
    rmSync(join(scratch, 'node_modules', 'b'), { recursive: true })
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap(entries))).toEqual(['b: not installed for @orivon/shim, the shrinkwrap has 1.0.0 (node_modules/b)'])
    install('node_modules/b', 'b', '1.0.0')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap({ 'node_modules/a': { version: '1.0.0' } }))).toEqual(['b: installed 1.0.0 for @orivon/shim, the shrinkwrap has no entry for it'])
  })

  it('reaches a package named like a Node builtin', () => {
    install(shim, '@orivon/shim', '0.1.0', { events: '^3' })
    install('node_modules/events', 'events', '3.3.0')
    expect(shrinkwrapMismatches(join(scratch, shim), shrinkwrap({ 'node_modules/events': { version: '3.2.0' } }))).toEqual(['events: installed 3.3.0 for @orivon/shim, the shrinkwrap has 3.2.0 (node_modules/events)'])
  })
})
