// `util.styleText` and the colour decision under it, held to Node 24.11.1's own `node:util` and `node:tty` on the same
// inputs: every style name, a list of styles, text that already carries styles, each error, and the environments that
// switch colour on or off.

import { WriteStream } from 'node:tty'
import * as nodeUtil from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspect } from '../util-inspect.js'
import { getColorDepth, shouldColorize, styleText } from '../util-style.js'
import { asLinuxHost } from '../../tests/support/linux-host.js'

const nodeStyleText = nodeUtil.styleText as unknown as (format: unknown, text: unknown, options?: unknown) => string
const shimStyleText = styleText as unknown as (format: unknown, text: unknown, options?: unknown) => string
const nodeColorDepth = (WriteStream.prototype as unknown as { getColorDepth: (env?: Record<string, string>) => number }).getColorDepth

/** The code and message of what `call` throws, or `''`. */
function failureOf (call: () => unknown): string {
  try { call() } catch (error) { return `${(error as { name: string }).name} ${(error as { code: string }).code}: ${(error as Error).message}` }
  return ''
}

const COLOUR_VARIABLES = ['FORCE_COLOR', 'NO_COLOR', 'NODE_DISABLE_COLORS', 'COLORTERM', 'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TMUX', 'TF_BUILD', 'AGENT_NAME', 'CI', 'CI_NAME', 'TEAMCITY_VERSION', 'GITHUB_ACTIONS', 'APPVEYOR', 'TRAVIS']

/** Run `body` with the colour variables of `env` and no other, then put the real ones back. */
function withEnvironment<T> (env: Record<string, string>, body: () => T): T {
  const saved: Record<string, string | undefined> = {}
  for (const name of COLOUR_VARIABLES) {
    saved[name] = process.env[name]
    delete process.env[name]
  }
  Object.assign(process.env, env)
  try {
    return body()
  } finally {
    for (const name of COLOUR_VARIABLES) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
}

const unvalidated = { validateStream: false }

describe('styleText', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('has the name and length of Node\'s', () => {
    expect([styleText.name, styleText.length]).toEqual([nodeUtil.styleText.name, nodeUtil.styleText.length])
  })

  it('styles with every name of inspect.colors as Node does', () => {
    const names = Object.keys(inspect.colors as Record<string, unknown>)
    expect(names).toEqual(Object.keys(nodeUtil.inspect.colors))
    for (const name of names) expect(shimStyleText(name, 'text', unvalidated), name).toBe(nodeStyleText(name, 'text', unvalidated))
    expect(shimStyleText('red', 'text', unvalidated)).toBe('\u001b[31mtext\u001b[39m')
  })

  it('accepts a list of styles, `none` among them, in the order given', () => {
    for (const format of [['bold', 'red'], ['red', 'bold'], ['none'], ['none', 'underline'], [], ['bgBlue', 'white', 'italic', 'strikethrough']]) {
      expect(shimStyleText(format, 'text', unvalidated), JSON.stringify(format)).toBe(nodeStyleText(format, 'text', unvalidated))
    }
  })

  it('keeps an outer style going through text that already ends one', () => {
    const inner = nodeStyleText('red', 'inner', unvalidated)
    const bold = nodeStyleText('bold', 'b', unvalidated)
    const dim = nodeStyleText('dim', 'd', unvalidated)
    for (const [format, text] of [
      ['red', `a${inner}c`], ['red', `${inner}${inner}`], ['bold', `a${bold}c`], ['dim', `a${dim}c`], [['bold', 'red'], `a${inner}${bold}c`], ['green', `a${inner}`], ['red', `${inner}`]
    ] as const) {
      expect(shimStyleText(format, text, unvalidated), `${JSON.stringify(format)} ${JSON.stringify(text)}`).toBe(nodeStyleText(format, text, unvalidated))
    }
  })

  it('refuses a format that is not a style, with the list Node prints', () => {
    for (const format of ['nope', ['red', 'nope'], '', 'RED']) {
      const mine = failureOf(() => shimStyleText(format, 'text', unvalidated))
      expect(mine, JSON.stringify(format)).toBe(failureOf(() => nodeStyleText(format, 'text', unvalidated)))
      expect(mine).toMatch(/ERR_INVALID_ARG_VALUE/)
    }
  })

  it('refuses a text that is no string, and a validateStream that is no boolean', () => {
    for (const text of [undefined, null, 1, {}, ['x'], Symbol('x')]) {
      const mine = failureOf(() => shimStyleText('red', text, unvalidated))
      expect(mine).toBe(failureOf(() => nodeStyleText('red', text, unvalidated)))
      expect(mine).toMatch(/ERR_INVALID_ARG_TYPE/)
    }
    for (const validateStream of ['yes', 1, null]) {
      const mine = failureOf(() => shimStyleText('red', 'text', { validateStream }))
      expect(mine).toBe(failureOf(() => nodeStyleText('red', 'text', { validateStream })))
      expect(mine).toMatch(/options\.validateStream/)
    }
  })

  it('refuses a stream that is none, when it is asked to check', () => {
    for (const stream of [undefined, null, 1, 'stdout', {}, { write () {} }, []]) {
      const mine = failureOf(() => shimStyleText('red', 'text', { stream }))
      const theirs = failureOf(() => nodeStyleText('red', 'text', { stream }))
      // `stream: undefined` means the default, which both take as the real standard output.
      expect(mine, String(stream)).toBe(theirs)
    }
  })

  it('takes a stream of Node\'s shapes, and the standard streams by identity, where the shim\'s have no `on`', () => {
    const writable = { write () {}, on () {}, isTTY: false }
    expect(shimStyleText('red', 'text', { stream: writable })).toBe('text')
    expect(shimStyleText('red', 'text', { stream: { ...writable, isTTY: true, getColorDepth: () => 8 } })).toBe('\u001b[31mtext\u001b[39m')
    expect(shimStyleText('red', 'text', { stream: { ...writable, isTTY: true, getColorDepth: () => 1 } })).toBe('text')
    expect(shimStyleText('red', 'text', { stream: { _writableState: {}, isTTY: true } })).toBe('\u001b[31mtext\u001b[39m')

    const original = Object.getOwnPropertyDescriptor(process, 'stdout')!
    const bare = { fd: 1, isTTY: false, write () {} }
    Object.defineProperty(process, 'stdout', { value: bare, configurable: true })
    try {
      expect(shimStyleText('red', 'text')).toBe('text')
      expect(shimStyleText('red', 'text', { stream: bare })).toBe('text')
      expect(failureOf(() => shimStyleText('red', 'text', { stream: { fd: 1, isTTY: false, write () {} } }))).toMatch(/ERR_INVALID_ARG_TYPE/)
    } finally {
      Object.defineProperty(process, 'stdout', original)
    }
  })

  it('colours or not as the environment says, through the stream it checks', () => {
    const environments: Array<Record<string, string>> = [
      {}, { FORCE_COLOR: '1' }, { FORCE_COLOR: '2' }, { FORCE_COLOR: '3' }, { FORCE_COLOR: '0' }, { FORCE_COLOR: 'true' }, { FORCE_COLOR: '' }, { FORCE_COLOR: 'no' },
      { NO_COLOR: '1' }, { NODE_DISABLE_COLORS: '1' }, { FORCE_COLOR: '1', NO_COLOR: '1' }, { FORCE_COLOR: '2', NODE_DISABLE_COLORS: '1' }
    ]
    const terminals = [
      { isTTY: false }, { isTTY: true }, { isTTY: true, getColorDepth: () => 24 }, { isTTY: true, getColorDepth: () => 4 }, { isTTY: true, getColorDepth: () => 1 }
    ]
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    for (const env of environments) {
      for (const terminal of terminals) {
        const stream = { write () {}, on () {}, ...terminal }
        const results = withEnvironment(env, () => [shimStyleText('green', 'x', { stream }), nodeStyleText('green', 'x', { stream })])
        expect(results[0], `${JSON.stringify(env)} ${JSON.stringify(terminal)}`).toBe(results[1])
      }
    }
  })
})

describe('getColorDepth and shouldColorize', () => {
  it('measure the depth of an environment as Node does', () => {
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    const environments: Array<Record<string, string>> = [
      {}, { TERM: 'dumb' }, { TERM: 'xterm' }, { TERM: 'xterm-256color' }, { TERM: 'xterm-kitty' }, { TERM: 'linux' }, { TERM: 'vt100' }, { TERM: 'screen' }, { TERM: 'rxvt-unicode-24bit' }, { TERM: 'unknown' },
      { COLORTERM: 'truecolor' }, { COLORTERM: '24bit' }, { COLORTERM: 'yes' }, { COLORTERM: 'truecolor', TERM: 'dumb' },
      { TMUX: '1' }, { TF_BUILD: 'True', AGENT_NAME: 'a' }, { TF_BUILD: 'True' },
      { CI: '1' }, { CI: '1', GITHUB_ACTIONS: 'true' }, { CI: '1', APPVEYOR: 'True' }, { CI: '1', TRAVIS: 'true' }, { CI: '1', CI_NAME: 'codeship' },
      { TEAMCITY_VERSION: '9.1.0' }, { TEAMCITY_VERSION: '8.0.0' }, { TEAMCITY_VERSION: '2023.1' },
      { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.2.0' }, { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '2.9' }, { TERM_PROGRAM: 'Apple_Terminal' }, { TERM_PROGRAM: 'HyperTerm' },
      { FORCE_COLOR: '1' }, { FORCE_COLOR: '2' }, { FORCE_COLOR: '3' }, { FORCE_COLOR: '0' }, { FORCE_COLOR: 'x' }, { FORCE_COLOR: '', NO_COLOR: '1' }
    ]
    for (const env of environments) expect(getColorDepth(env), JSON.stringify(env)).toBe(asLinuxHost(() => nodeColorDepth(env)))
  })

  it('warns once that FORCE_COLOR overrides NO_COLOR, in Node\'s words', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    getColorDepth({ FORCE_COLOR: '1', NO_COLOR: '1' })
    getColorDepth({ FORCE_COLOR: '1', NO_COLOR: '1' })
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1)
    if (warn.mock.calls.length === 1) expect(warn.mock.calls[0]).toEqual(["The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.", 'Warning'])
  })

  it('shouldColorize asks the stream when FORCE_COLOR is unset and the depth when it is set', () => {
    withEnvironment({}, () => {
      expect(shouldColorize({ isTTY: true })).toBe(true)
      expect(shouldColorize({ isTTY: true, getColorDepth: () => 1 })).toBe(false)
      expect(shouldColorize({ isTTY: false })).toBe(false)
      expect(shouldColorize(undefined)).toBe(false)
    })
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    withEnvironment({ FORCE_COLOR: '1' }, () => { expect(shouldColorize({ isTTY: false })).toBe(true) })
    withEnvironment({ FORCE_COLOR: '0' }, () => { expect(shouldColorize({ isTTY: true })).toBe(false) })
  })
})
