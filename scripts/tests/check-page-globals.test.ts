// The guard's own tests. It exists to stop a page global being locked
// against replacement (Orivon's ADR-0021), and the ways someone would route around it
// -- omitting `writable` rather than writing `false`, naming the property
// through a variable, hiding the call in a comment, defining it through
// `Object.defineProperties` or `Reflect.defineProperty` -- each get a test of
// their own, because a guard that only catches the obvious spelling catches
// nothing a copy-paste would not have written differently.
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPageGlobals, ORIVON_OWN_GLOBALS, SCANNED_DIRECTORIES } from '../check-page-globals.mjs'

/** A git repo whose tracked files are exactly those given. */
const repo = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'orivon-page-globals-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  for (const [name, body] of Object.entries(files)) {
    const full = join(root, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  execFileSync('git', ['add', '-A'], { cwd: root })
  return root
}

/** One install site in a scanned directory, as the only content of a file. */
const install = (descriptor: string, target = 'target', property = "'fetch'"): string =>
  `export function installX (target: unknown): void {\n  Object.defineProperty(${target}, ${property}, ${descriptor})\n}\n`

const PLATFORM = '{ value: f, writable: true, configurable: true, enumerable: true }'
const LOCKED = '{ value: f, writable: false, configurable: false, enumerable: true }'

const CLEAN = { ok: true, offenders: [], unjustified: [], exempted: [], unparsed: [], unreadable: [] }

describe('the rule', () => {
  it('passes a global carrying the platform\'s own descriptor', () => {
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': install(PLATFORM) }))).toEqual(CLEAN)
  })

  it('fails a global the descriptor locks in as many words', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': install(LOCKED) }))
    expect(result.ok).toBe(false)
    expect(result.offenders).toEqual([
      { file: 'src/shim/a.ts', line: 2, property: 'fetch', reason: 'the descriptor locks it explicitly' }
    ])
  })

  it('fails a global that merely OMITS writable, since it defaults to false', () => {
    // The evasion a guard reading only what was written would miss:
    // `{ value: f }` locks exactly as `{ writable: false }` does.
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': install('{ value: f, enumerable: true }') }))
    expect(result.ok).toBe(false)
    expect(result.offenders[0]?.reason).toMatch(/default to false/)
  })

  it('leaves a non-global target alone when it merely omits writable', () => {
    // Function.prototype.name is { writable: false, configurable: true } in
    // the platform itself, and src/shim-electron/unimplemented.ts restores
    // exactly that. Flagging it would make the guard wrong, not strict.
    const source = install('{ value: prop, configurable: true }', 'fn', "'name'")
    expect(checkPageGlobals(repo({ 'src/shim-electron/a.ts': source }))).toEqual(CLEAN)
  })

  it.each([...ORIVON_OWN_GLOBALS])('leaves %s alone -- Orivon owns the name, the platform sets no contract for it', (name) => {
    const source = install(LOCKED, 'target', `'${name}'`)
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source }))).toEqual(CLEAN)
  })

  it.each(['window', 'globalThis', 'self'])('recognises %s as a page global, not only `target`', (global) => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': install('{ value: f }', global) }))
    expect(result.ok).toBe(false)
  })

  it('leaves a Symbol.for(...) key alone, even locked -- it was never a platform global to shadow', () => {
    const source = install(LOCKED, 'target', "Symbol.for('orivon:children')")
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source }))).toEqual(CLEAN)
  })

  it('still fails a plain variable holding a symbol -- only the literal Symbol.for(...) form is read', () => {
    const source = install(LOCKED, 'target', 'CHILDREN_SYMBOL')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 2 }])
  })
})

describe('the escape hatch', () => {
  const pragma = (comment: string): string =>
    `export function installX (target: unknown): void {\n  ${comment}\n  Object.defineProperty(target, 'fetch', ${LOCKED})\n}\n`

  it('exempts a lock whose pragma gives a reason', () => {
    const source = pragma('// orivon:locked-global -- the platform locks this one too')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(true)
    expect(result.exempted).toEqual([
      { file: 'src/shim/a.ts', line: 3, property: 'fetch', reason: 'the platform locks this one too' }
    ])
  })

  it('fails a bare pragma, because an exemption that costs nothing stops meaning anything', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': pragma('// orivon:locked-global') }))
    expect(result.ok).toBe(false)
    expect(result.unjustified).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'fetch' }])
    expect(result.offenders).toEqual([])
  })

  it('finds a pragma sitting above an intervening comment block', () => {
    const source =
      "export function installX (target: unknown): void {\n" +
      "  // orivon:locked-global -- stated once, at the top of the block\n" +
      "  // Everything below is ordinary prose about the line that follows,\n" +
      "  // and must not hide the pragma from the guard.\n" +
      `  Object.defineProperty(target, 'fetch', ${LOCKED})\n}\n`
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source })).ok).toBe(true)
  })

  it('does not let a pragma from an earlier, unrelated call carry down past real code', () => {
    const source =
      "export function installX (target: unknown): void {\n" +
      "  // orivon:locked-global -- belongs to the call on the next line only\n" +
      `  Object.defineProperty(target, 'orivon', ${LOCKED})\n` +
      "  const f = () => undefined\n" +
      `  Object.defineProperty(target, 'fetch', ${LOCKED})\n}\n`
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(false)
    expect(result.offenders.map((o) => o.property)).toEqual(['fetch'])
  })
})

/** A function whose only content is the given statement, always on line 3, under the given line (or a blank one). */
const within = (above: string, statement: string, target = 'target'): string =>
  `export function installX (${target}: unknown): void {\n${above === '' ? '' : `  ${above}`}\n  ${statement}\n}\n`

describe('Object.defineProperties', () => {
  const many = (map: string, target = 'target'): string => `Object.defineProperties(${target}, ${map})`

  it('passes a map whose every descriptor is the platform\'s own', () => {
    const map = '{ fetch: { value: f, writable: true, configurable: true }, "Request": { value: r, writable: true, configurable: true } }'
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': within('', many(map)) }))).toEqual(CLEAN)
  })

  it('fails a global a descriptor of the map locks with `writable: false`', () => {
    const map = '{ fetch: { value: f, writable: false, configurable: true } }'
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', many(map)) }))
    expect(result.ok).toBe(false)
    expect(result.offenders).toEqual([
      { file: 'src/shim/a.ts', line: 3, property: 'fetch', reason: 'the descriptor locks it explicitly' }
    ])
  })

  it('names every locked entry of the map, and only those', () => {
    const map = '{ a: { value: 1, writable: true, configurable: true }, b: { value: 2, writable: false }, \'c\': { value: 3, configurable: false }, }'
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', many(map, 'fn'), 'fn') }))
    expect(result.offenders.map((o) => o.property)).toEqual(['b', 'c'])
  })

  it('fails a global whose map entry merely omits writable, since it defaults to false', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', many('{ fetch: { value: f, enumerable: true } }')) }))
    expect(result.ok).toBe(false)
    expect(result.offenders[0]?.reason).toMatch(/default to false/)
  })

  it('leaves a non-global target with no explicit false alone', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', many('{ name: { value: n, configurable: true } }', 'fn'), 'fn') }))
    expect(result).toEqual(CLEAN)
  })

  it('exempts a locked entry whose pragma gives a reason, and reports it', () => {
    const source = within(
      '// orivon:locked-global -- Node gives a bound function this length',
      many('{ length: { value: 1, writable: false, configurable: true } }', 'bound'),
      'bound'
    )
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(true)
    expect(result.exempted).toEqual([
      { file: 'src/shim/a.ts', line: 3, property: 'length', reason: 'Node gives a bound function this length' }
    ])
  })

  it('fails a locked entry under a bare pragma', () => {
    const source = within('// orivon:locked-global', many('{ length: { value: 1, writable: false } }', 'bound'), 'bound')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(false)
    expect(result.unjustified).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'length' }])
  })

  it('reads a map spread over several lines, and a call inside a comment is not read', () => {
    const source =
      "// Object.defineProperties(window, { fetch: { writable: false } })\n" +
      "export function installX (target: unknown): void {\n" +
      "  Object.defineProperties(target, {\n    fetch: {\n      value: f,\n      writable: false\n    }\n  })\n}\n"
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.offenders).toEqual([
      { file: 'src/shim/a.ts', line: 3, property: 'fetch', reason: 'the descriptor locks it explicitly' }
    ])
  })

  it('does not read a lock hidden after a comma inside a string or a nested call', () => {
    const map = '{ a: { value: g(1, 2), writable: true, configurable: true }, b: { value: "x, y", writable: false } }'
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', many(map, 'fn'), 'fn') }))
    expect(result.offenders.map((o) => o.property)).toEqual(['b'])
  })
})

describe('Reflect.defineProperty', () => {
  it('passes a global carrying the platform\'s own descriptor', () => {
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': within('', `Reflect.defineProperty(target, 'fetch', ${PLATFORM})`) }))).toEqual(CLEAN)
  })

  it('fails a global the descriptor locks, exactly as Object.defineProperty does', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', `Reflect.defineProperty(target, 'fetch', ${LOCKED})`) }))
    expect(result.offenders).toEqual([
      { file: 'src/shim/a.ts', line: 3, property: 'fetch', reason: 'the descriptor locks it explicitly' }
    ])
  })

  it('exempts a lock whose pragma gives a reason', () => {
    const source = within('// orivon:locked-global -- not a page global', `Reflect.defineProperty(fn, 'name', ${LOCKED})`, 'fn')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.exempted).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'name', reason: 'not a page global' }])
  })

  it('treats a computed name like Object.defineProperty does: unparsed', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': within('', `Reflect.defineProperty(target, key, ${PLATFORM})`) }))
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
  })
})

describe('a call it cannot read', () => {
  const READ_BY = 'the copy is a plain object an app is handed, never a page global'
  const computed = (above: string, target = 'copy'): string =>
    within(above, `Object.defineProperty(${target}, key, ${PLATFORM})`, target)
  const map = (above: string, target = 'copy'): string =>
    within(above, `Object.defineProperties(${target}, descriptors)`, target)

  it('is exempted off a page global by a pragma that gives a reason, and the exemption names what was unreadable', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': computed(`// orivon:locked-global -- ${READ_BY}`) }))
    expect(result.ok).toBe(true)
    expect(result.exempted).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'key', reason: READ_BY }])
    expect(result.unparsed).toEqual([])
  })

  it('is exempted the same way when it defines a whole descriptor map held in a variable', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': map(`// orivon:locked-global -- ${READ_BY}`) }))
    expect(result.ok).toBe(true)
    expect(result.exempted).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'descriptors', reason: READ_BY }])
  })

  it('fails under a bare pragma: an exemption that gives no reason is no exemption', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': computed('// orivon:locked-global') }))
    expect(result.ok).toBe(false)
    expect(result.unjustified).toEqual([{ file: 'src/shim/a.ts', line: 3, property: 'key' }])
    expect(result.exempted).toEqual([])
  })

  it('fails with no pragma, as it always did', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': computed('') }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
  })

  it('fails on a page global whatever the pragma says', () => {
    for (const global of ['target', 'window', 'globalThis', 'self']) {
      const result = checkPageGlobals(repo({ 'src/shim/a.ts': computed(`// orivon:locked-global -- ${READ_BY}`, global) }))
      expect(result.ok, global).toBe(false)
      expect(result.unparsed, global).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
      expect(result.exempted, global).toEqual([])
    }
  })

  it('fails a descriptor map on a page global whatever the pragma says', () => {
    const named = within(`// orivon:locked-global -- ${READ_BY}`, 'Object.defineProperties(target, { [key]: { value, writable: true, configurable: true } })')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': named }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
    expect(result.exempted).toEqual([])
  })

  it('fails a page global reached through a longer expression, whatever the pragma says', () => {
    for (const expression of ['(window as any)', 'window.document', 'unwrap(globalThis)']) {
      const source = within(`// orivon:locked-global -- ${READ_BY}`, `Object.defineProperty(${expression}, key, ${PLATFORM})`)
      const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
      expect(result.ok, expression).toBe(false)
      expect(result.exempted, expression).toEqual([])
    }
  })

  it('does not take a property that is merely called target for the page global', () => {
    const source = within(`// orivon:locked-global -- ${READ_BY}`, `Object.defineProperty(event.target, key, ${PLATFORM})`, 'event')
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source })).ok).toBe(true)
  })

  it.each([
    ['a shorthand', '{ fetch }'],
    ['a spread', '{ ...others }'],
    ['a computed name', '{ [key]: { value: 1, writable: true, configurable: true } }'],
    ['a method', '{ get fetch () { return f } }'],
    ['a map cast to its type', '{ a: { value: 1 } } as PropertyDescriptorMap'],
    ['a call', 'Object.getOwnPropertyDescriptors(original)']
  ])('is not read when the descriptor map is %s, so it needs the pragma off a page global', (_, descriptors) => {
    const call = (above: string, target: string): string =>
      within(above, `Object.defineProperties(${target}, ${descriptors})`, target)
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': call('', 'copy') })).unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': call(`// orivon:locked-global -- ${READ_BY}`, 'copy') })).ok).toBe(true)
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': call(`// orivon:locked-global -- ${READ_BY}`, 'target') })).ok).toBe(false)
  })

  it('does not take a target that is not a plain identifier for a read call: a member target needs the pragma too', () => {
    const source = within('', `Reflect.defineProperty(Klass.prototype, 'name', ${PLATFORM})`, 'Klass')
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source })).unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
  })

  it('fails an unbalanced call under a pragma, since nothing of it can be read', () => {
    const source = "export function installX (copy: unknown): void {\n  // orivon:locked-global -- a reason\n  Object.defineProperty(copy, key, { value: f\n"
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 3 }])
  })

  it('does not let a pragma carry down past real code to a later unreadable call', () => {
    const source =
      "export function installX (copy: unknown): void {\n" +
      `  // orivon:locked-global -- ${READ_BY}\n` +
      `  Object.defineProperty(copy, firstKey, ${PLATFORM})\n` +
      "  const f = () => undefined\n" +
      `  Object.defineProperty(copy, secondKey, ${PLATFORM})\n}\n`
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.exempted.map((e) => e.line)).toEqual([3])
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 5 }])
  })

  it('names a long unreadable argument by its first 40 characters', () => {
    const long = 'Object.getOwnPropertyDescriptors(someVeryLongNameOfAnOriginalFunction)'
    const source = within(`// orivon:locked-global -- ${READ_BY}`, `Object.defineProperties(copy, ${long})`, 'copy')
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.exempted[0]?.property).toBe(`${long.slice(0, 37)}...`)
  })
})

describe('what it reads', () => {
  it('ignores a call that is only an example inside a comment', () => {
    const source =
      "// A worked example of what NOT to write:\n" +
      `//   Object.defineProperty(target, 'fetch', ${LOCKED})\n` +
      install(PLATFORM)
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source })).ok).toBe(true)
  })

  it('ignores a call inside a block comment, and still reports later lines correctly', () => {
    const source =
      `/*\n  Object.defineProperty(target, 'fetch', ${LOCKED})\n*/\n` +
      install(LOCKED)
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.offenders).toEqual([
      { file: 'src/shim/a.ts', line: 5, property: 'fetch', reason: 'the descriptor locks it explicitly' }
    ])
  })

  it('reads a call spread over several lines', () => {
    const source =
      "export function installX (target: unknown): void {\n" +
      "  Object.defineProperty(\n    target,\n    'fetch',\n    { value: f, writable: false }\n  )\n}\n"
    expect(checkPageGlobals(repo({ 'src/shim/a.ts': source })).ok).toBe(false)
  })

  it.each(SCANNED_DIRECTORIES)('scans %s', (dir) => {
    expect(checkPageGlobals(repo({ [`${dir}a.ts`]: install(LOCKED) })).ok).toBe(false)
  })

  it('leaves directories that cannot reach a page global alone', () => {
    // src/contracts/ holds types and limits; it has no page to install onto,
    // and a lock there is an ordinary object being frozen.
    expect(checkPageGlobals(repo({ 'src/contracts/a.ts': install(LOCKED) }))).toEqual(CLEAN)
  })

  it('ignores a .d.ts, which is ambient rather than authored against this rule', () => {
    expect(checkPageGlobals(repo({ 'src/shim/a.d.ts': install(LOCKED) }))).toEqual(CLEAN)
  })
})

describe('bypass resistance', () => {
  it('fails a property named through a variable rather than a literal', () => {
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': install(LOCKED, 'target', 'NAME') }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 2 }])
  })

  it('fails an unbalanced call rather than skipping it', () => {
    const source = "export function installX (target: unknown): void {\n  Object.defineProperty(target, 'fetch', { value: f\n"
    const result = checkPageGlobals(repo({ 'src/shim/a.ts': source }))
    expect(result.ok).toBe(false)
    expect(result.unparsed).toEqual([{ file: 'src/shim/a.ts', line: 2 }])
  })
})

describe('reporting', () => {
  it('reports a tracked file it cannot read rather than passing it silently', () => {
    // Tracked by git, absent from the filesystem: its install sites are
    // unknown, not absent, so it must not read as compliant.
    const root = repo({ 'src/shim/gone.ts': install(PLATFORM) })
    rmSync(join(root, 'src/shim/gone.ts'))
    const result = checkPageGlobals(root)
    expect(result.ok).toBe(false)
    expect(result.unreadable.map((u) => u.file)).toEqual(['src/shim/gone.ts'])
  })

  it('reports a tracked file that is a directory now, as every system fails to read it', () => {
    const root = repo({ 'src/shim/dir.ts': install(PLATFORM) })
    rmSync(join(root, 'src/shim/dir.ts'))
    mkdirSync(join(root, 'src/shim/dir.ts'))
    const result = checkPageGlobals(root)
    expect(result.ok).toBe(false)
    expect(result.unreadable).toEqual([{ file: 'src/shim/dir.ts', error: 'EISDIR' }])
  })

  // Windows has no mode that denies a read to the file's owner: chmod only sets or clears the read-only attribute, which a read ignores.
  // Root reads what the mode denies.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a file the permissions deny', () => {
    const root = repo({ 'src/shim/shut.ts': install(PLATFORM) })
    chmodSync(join(root, 'src/shim/shut.ts'), 0o000)
    const result = checkPageGlobals(root)
    chmodSync(join(root, 'src/shim/shut.ts'), 0o644)
    expect(result.ok).toBe(false)
    expect(result.unreadable.map((u) => u.file)).toEqual(['src/shim/shut.ts'])
  })

  it('fails loudly on a non-git directory instead of reporting clean', () => {
    // A git failure must never read the same as "nothing to check": a locked
    // global in a git-less copy would otherwise pass.
    const root = mkdtempSync(join(tmpdir(), 'orivon-page-globals-nogit-'))
    const result = checkPageGlobals(root)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/could not list git-tracked files/)
  })

  it('sorts every report by path, then by line', () => {
    const two = install(LOCKED) + install(LOCKED, 'target', "'process'")
    const result = checkPageGlobals(repo({ 'src/shim/b.ts': two, 'src/shim/a.ts': install(LOCKED) }))
    expect(result.offenders.map((o) => `${o.file}:${o.line}`)).toEqual([
      'src/shim/a.ts:2', 'src/shim/b.ts:2', 'src/shim/b.ts:5'
    ])
  })
})
