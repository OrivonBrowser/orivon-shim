// net._normalizeArgs: the pair [options, callback] that connect, Socket#connect and Server#listen read their overloads
// with, held to real Node's by the same argument lists, and to Socket#connect taking a normalised pair as it is.

import * as nodeNet from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { isPipeName, normalizeArgs, normalizeConnectArgs, normalizedArgsSymbol } from '../args.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { Socket, kDial } from '../socket.js'
import { outcome } from './support/outcome.js'

/** `_normalizeArgs` is Node's but not in @types/node. */
const nodeNormalizeArgs = (nodeNet as unknown as { _normalizeArgs: (args: ArrayLike<unknown>) => unknown[] })._normalizeArgs
const callback = (): void => {}
const options = { port: 80 }

/** Argument lists of each form, and each odd one. */
const ARGUMENTS: Array<[string, unknown[]]> = [
  ['none', []],
  ['an options object', [options]],
  ['options and a callback', [options, callback]],
  ['options, then something that is no callback', [options, 5]],
  ['null', [null]],
  ['undefined', [undefined]],
  ['a port', [80]],
  ['a port and a callback', [80, callback]],
  ['a port and a host', [80, 'host']],
  ['a port, a host and a callback', [80, 'host', callback]],
  ['a port, a host and something that is no callback', [80, 'host', 5]],
  ['a port and a host that is no string', [80, 5, callback]],
  ['a path', ['/tmp/x.sock']],
  ['a path and a callback', ['/tmp/x.sock', callback]],
  ['a negative number as a string', ['-1']],
  ['a number as a string', ['80']],
  ['hex as a string', ['0x10']],
  ['an empty string', ['']],
  ['spaces', ['  ']],
  ['Infinity as a string', ['Infinity']],
  ['minus zero as a string', ['-0']],
  ['an exponent as a string', ['1e2']],
  ['a function', [callback]],
  ['an array', [[1, 2]]],
  ['a number that is not a string', [-5]],
  ['a boolean', [true]]
]

describe('net._normalizeArgs', () => {
  it.each(ARGUMENTS)('answers for %s what Node answers', (_name, args) => {
    const flat = (value: unknown): unknown => [...(value as unknown[])].map((item) => item === callback ? 'callback' : item)
    expect(outcome(() => normalizeArgs(args), flat)).toEqual(outcome(() => nodeNormalizeArgs(args), flat))
  })

  it('marks what it answers with a symbol of its own, and reads an arguments object and an array-like', () => {
    expect(normalizeArgs([80])[normalizedArgsSymbol]).toBe(true)
    expect(normalizeArgs([])[normalizedArgsSymbol]).toBe(true)
    const like = { length: 2, 0: 80, 1: 'h' }
    expect([...normalizeArgs(like)]).toEqual([...nodeNormalizeArgs(like)])
    const viaArguments = (function (..._rest: unknown[]) { return normalizeArgs(arguments) })(80, 'h', callback)
    expect([...viaArguments]).toEqual([{ port: 80, host: 'h' }, callback])
    expect(() => normalizeArgs(undefined as never)).toThrow(TypeError)
    expect(() => nodeNormalizeArgs(undefined as never)).toThrow(TypeError)
  })

  it('hands back the options object it was given, not a copy', () => {
    expect(normalizeArgs([options])[0]).toBe(options)
  })

  it('reads a negative number as a string for a path, the way Node does, and a port for what is not negative', () => {
    expect(isPipeName('-1')).toBe(true)
    expect(isPipeName('abc')).toBe(true)
    for (const text of ['0', '80', '0x10', '', '  ', 'Infinity', '-0', '1e2']) expect(isPipeName(text)).toBe(false)
    expect(isPipeName(80)).toBe(false)
  })

  it('has the name and length Node\'s has', () => {
    expect([normalizeArgs.name, normalizeArgs.length]).toEqual([nodeNormalizeArgs.name, nodeNormalizeArgs.length])
  })
})

describe('Socket#connect given a normalised pair', () => {
  it('takes the pair as it is, as Node does, so the options inside it are dialled', async () => {
    const dial = vi.fn(async () => createFakeTcpSocket().socket)
    const connected = vi.fn()
    const socket = new Socket({ [kDial]: dial })
    socket.connect(normalizeArgs([6881, 'peer.example', connected]) as never)
    await vi.waitFor(() => expect(dial).toHaveBeenCalledOnce())
    expect(dial).toHaveBeenCalledWith({ host: 'peer.example', port: 6881, signal: expect.any(AbortSignal) })
    await vi.waitFor(() => expect(connected).toHaveBeenCalledOnce())
  })

  it('reads an array that is not a normalised pair as an options object, as Node does', () => {
    expect(normalizeConnectArgs([[80, 'h']]).options).toEqual([80, 'h'])
    expect(normalizeConnectArgs([normalizeArgs([80, 'h'])]).options).toEqual({ port: 80, host: 'h' })
  })
})
