// `path.matchesGlob` is minimatch 10.0.3 called as Node 24.11.1's lib/internal/fs/glob.js calls it. The cases are those
// of Node's test-path-glob.js, then the ones each option decides (answers measured on Node 24.11.1), then Node beside
// the shim over generated pairs where this machine runs that Node on Linux.

import nodePath from 'node:path'
import { describe, expect, it } from 'vitest'
import path, * as pathNamespace from '../path.js'
import { matchGlobPattern } from '../path-glob.js'

type Matcher = (path: unknown, pattern: unknown) => boolean
const flavours = { posix: path as unknown as { matchesGlob: Matcher }, win32: (path as unknown as { win32: { matchesGlob: Matcher } }).win32 }
const nodeFlavours = { posix: nodePath.posix as unknown as { matchesGlob: Matcher }, win32: nodePath.win32 as unknown as { matchesGlob: Matcher } }

const MEASURED_HERE = process.versions.node === '24.11.1' && process.platform === 'linux'

type Case = readonly [path: string, pattern: string, matches: boolean]

const NODE_TEST: Record<'win32' | 'posix', readonly Case[]> = {
  win32: [
    ['foo\\bar\\baz', 'foo\\[bcr]ar\\baz', true],
    ['foo\\bar\\baz', 'foo\\[!bcr]ar\\baz', false],
    ['foo\\bar\\baz', 'foo\\[bc-r]ar\\baz', true],
    ['foo\\bar\\baz', 'foo\\*\\!bar\\*\\baz', false],
    ['foo\\bar1\\baz', 'foo\\bar[0-9]\\baz', true],
    ['foo\\bar5\\baz', 'foo\\bar[0-9]\\baz', true],
    ['foo\\barx\\baz', 'foo\\bar[a-z]\\baz', true],
    ['foo\\bar\\baz\\boo', 'foo\\[bc-r]ar\\baz\\*', true],
    ['foo\\bar\\baz', 'foo/**', true],
    ['foo\\bar\\baz', '*', false]
  ],
  posix: [
    ['foo/bar/baz', 'foo/[bcr]ar/baz', true],
    ['foo/bar/baz', 'foo/[!bcr]ar/baz', false],
    ['foo/bar/baz', 'foo/[bc-r]ar/baz', true],
    ['foo/bar/baz', 'foo/*/!bar/*/baz', false],
    ['foo/bar1/baz', 'foo/bar[0-9]/baz', true],
    ['foo/bar5/baz', 'foo/bar[0-9]/baz', true],
    ['foo/barx/baz', 'foo/bar[a-z]/baz', true],
    ['foo/bar/baz/boo', 'foo/[bc-r]ar/baz/*', true],
    ['foo/bar/baz', 'foo/**', true],
    ['foo/bar/baz', '*', false]
  ]
}

describe('path.matchesGlob, the cases of Node\'s test-path-glob.js', () => {
  it.each(['win32', 'posix'] as const)('%s', (flavour) => {
    for (const [subject, pattern, expected] of NODE_TEST[flavour]) {
      expect(flavours[flavour].matchesGlob(subject, pattern), `${subject} against ${pattern}`).toBe(expected)
    }
  })

  it('refuses what is no string, naming the argument', () => {
    expect(() => flavours.posix.matchesGlob(123, 'foo/bar/baz')).toThrow(/.*must be of type string.*/)
    expect(() => flavours.posix.matchesGlob('foo/bar/baz', 123)).toThrow(/.*must be of type string.*/)
    expect(() => flavours.posix.matchesGlob(123, 'x')).toThrow(expect.objectContaining({
      name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "path" argument must be of type string. Received type number (123)'
    }))
    expect(() => flavours.win32.matchesGlob('x', undefined)).toThrow(expect.objectContaining({
      name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "pattern" argument must be of type string. Received undefined'
    }))
    expect(() => flavours.posix.matchesGlob({}, 'x')).toThrow(expect.objectContaining({ message: 'The "path" argument must be of type string. Received an instance of Object' }))
  })
})

describe('path.matchesGlob, the members', () => {
  it('is the same function on path and on path.posix, and the namespace has it', () => {
    expect(typeof flavours.posix.matchesGlob).toBe('function')
    expect(flavours.posix.matchesGlob).toBe((path as unknown as { posix: { matchesGlob: unknown } }).posix.matchesGlob)
    expect(pathNamespace.matchesGlob).toBe(flavours.posix.matchesGlob)
    expect(flavours.win32.matchesGlob).not.toBe(flavours.posix.matchesGlob)
    expect(flavours.posix.matchesGlob.name).toBe(nodeFlavours.posix.matchesGlob.name)
  })

  it('takes the pattern rules of the flavour it is called on', () => {
    expect(matchGlobPattern('foo\\bar', 'foo/*', true)).toBe(true)
    expect(matchGlobPattern('foo\\bar', 'foo/*', false)).toBe(false)
  })
})

describe('path.matchesGlob, what each option decides (measured on Node 24.11.1)', () => {
  const cases: ReadonlyArray<readonly [flavour: 'posix' | 'win32', ...Case]> = [
    // nocase is off: Node turns it on only on macOS and Windows hosts, and the guest is Linux
    ['posix', 'FOO', 'foo', false], ['posix', 'foo', 'FOO', false], ['win32', 'FOO', 'foo', false], ['posix', 'Foo.TXT', '*.txt', false],
    ['win32', 'c:\\foo', 'C:\\FOO', false],
    // nonegate and nocomment: a leading ! or # is a character of the pattern
    ['posix', '!foo', '!foo', true], ['posix', 'bar', '!foo', false], ['posix', '#foo', '#foo', true],
    // windowsPathsNoEscape: a backslash in a pattern is a separator, on both flavours, and escapes nothing
    ['posix', 'foo/bar', 'foo\\bar', true], ['posix', 'foo/bar', 'foo\\*', true], ['posix', 'foo*', 'foo\\*', false], ['posix', 'a*b', 'a\\*b', false],
    ['posix', 'aXb', 'a\\*b', false], ['posix', 'a', '\\', false], ['posix', '\\', '\\', false],
    // platform: win32 reads a backslash in the path as a separator, and a drive or a UNC root in the pattern
    ['win32', 'foo\\bar', 'foo/*', true], ['win32', 'foo/bar', 'foo\\*', true], ['win32', 'C:\\foo\\bar', 'c:/foo/*', true],
    ['win32', '\\\\server\\share\\x', '//server/share/*', true], ['win32', '//server/share/x', '//server/share/*', true],
    // optimizationLevel 2 folds a segment that goes up and down again
    ['posix', 'a/c', 'a/b/../c', true], ['posix', 'a/b/../c', 'a/b/../c', true], ['posix', 'a/b', 'a/./b', true], ['posix', 'a//b', 'a/b', true],
    // what minimatch matches whatever the options
    ['posix', 'a.js', '*.{js,ts}', true], ['posix', 'a.ts', '*.{js,ts}', true], ['posix', 'a.css', '*.{js,ts}', false],
    ['posix', 'a/b/c.js', '**/*.js', true], ['posix', 'c.js', '**/*.js', true], ['posix', '.hidden', '*', false], ['posix', '.hidden', '.*', true],
    ['posix', 'a/.hidden/b', 'a/**/b', false], ['posix', 'ab', '+(a|b)', true], ['posix', 'abab', '+(a|b)', true], ['posix', 'abc', '?(a|b)c', false],
    ['posix', '', '', true], ['posix', 'a', '', false], ['posix', '', '*', false], ['posix', 'a/b', 'a/**', true], ['posix', 'a', 'a/**', false],
    ['posix', 'file1', 'file[0-9]', true], ['posix', 'file10', 'file[0-9]', false], ['posix', 'fileA', 'file[[:alpha:]]', true], ['posix', 'a]', 'a[]]', true],
    ['posix', 'a1', 'a{1..3}', true], ['posix', 'a4', 'a{1..3}', false], ['posix', '{', '{', true], ['posix', 'x', '{', false],
    ['posix', '/a/b', '/a/*', true], ['posix', 'a/b', '/a/*', false]
  ]

  it.each(cases)('%s: %s against %s', (flavour, subject, pattern, expected) => {
    expect(flavours[flavour].matchesGlob(subject, pattern)).toBe(expected)
  })
})

function generator (seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const PATH_PIECES = ['a', 'b', 'FOO', 'foo', '.', '..', '/', '\\', '//', 'c:', '.hidden', '.js', 'x.ts', '!', '#', ' ']
const PATTERN_PIECES = [
  '*', '**', '?', 'a', 'foo', 'FOO', '.', '..', '/', '\\', '//', '[a-c]', '[!a]', '{a,b}', '{1..3}', '+(a|b)', '!(a)', '@(a|b)', '*.js', '.*', '!', '#', '(', '[', '{', 'c:'
]

function generated (pieces: readonly string[], next: () => number): string {
  const count = Math.floor(next() * 6)
  let out = ''
  for (let at = 0; at < count; at++) out += pieces[Math.floor(next() * pieces.length)] ?? ''
  return out
}

describe.skipIf(!MEASURED_HERE)('path.matchesGlob beside the Node of this machine, over generated pairs', () => {
  it.each(['posix', 'win32'] as const)('%s', (flavour) => {
    const next = generator(2411)
    const wrong: unknown[] = []
    for (let at = 0; at < 4000 && wrong.length < 5; at++) {
      const subject = generated(PATH_PIECES, next)
      const pattern = generated(PATTERN_PIECES, next)
      const shim = flavours[flavour].matchesGlob(subject, pattern)
      const node = nodeFlavours[flavour].matchesGlob(subject, pattern)
      if (shim !== node) wrong.push({ subject, pattern, shim, node })
    }
    expect(wrong).toEqual([])
  })
})
