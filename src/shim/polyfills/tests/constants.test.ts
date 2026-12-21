import { execFileSync } from 'node:child_process'
import * as nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import * as nodeOs from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import constants from '../constants.js'
import type { SupportTable } from '../../support-table.js'

const supportTable = JSON.parse(nodeFs.readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
const nodeRequire = createRequire(import.meta.url)
const real = nodeRequire('node:constants') as Record<string, string | number>
const nodeCrypto = nodeRequire('node:crypto') as { constants: Record<string, string | number> }

/**
 * Node's own `constants` are the oracle only where Node is what the shim presents: Linux on x86-64. macOS and Windows
 * number the same flags, errnos and signals differently (`O_CREAT` is 512 on macOS and Windows, 64 on Linux), and Linux
 * on arm64 numbers `O_DIRECTORY` and `O_NOFOLLOW` differently.
 */
const HOST_IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64'

describe('constants', () => {
  it.skipIf(!HOST_IS_LINUX_X64)('carries the names and values of Node\'s module, which graceful-fs and random-access-file read their open flags from', () => {
    // The UV_* and crypto names, and the OpenSSL version, vary with the build (a Node patch release);
    // every open flag, mode, errno and signal name must be here with Node's value.
    const fsFlags = Object.fromEntries(Object.entries(nodeFs.constants).filter(([name]) => /^(O_|S_|[FRWX]_OK$)/.test(name)))
    const required = { ...fsFlags, ...nodeOs.constants.errno, ...nodeOs.constants.signals }
    for (const [name, value] of Object.entries(required)) expect(constants[name], name).toBe(value)
    // Names a build may add or drop are not asserted, but a value that is not a build detail must agree.
    for (const name of ['RSA_PKCS1_PADDING', 'RSA_PKCS1_OAEP_PADDING']) if (name in real) expect(constants[name], name).toBe(real[name])
  })

  it('numbers its flags, errnos and signals as Linux on x86-64 does, whatever host runs the tests', () => {
    // Linux x86-64 values, written out: the host's Node cannot vouch for them anywhere else.
    expect({
      O_RDONLY: constants.O_RDONLY, O_WRONLY: constants.O_WRONLY, O_RDWR: constants.O_RDWR, O_CREAT: constants.O_CREAT, O_EXCL: constants.O_EXCL,
      O_TRUNC: constants.O_TRUNC, O_APPEND: constants.O_APPEND, O_NONBLOCK: constants.O_NONBLOCK, O_DIRECTORY: constants.O_DIRECTORY, O_NOFOLLOW: constants.O_NOFOLLOW,
      S_IFMT: constants.S_IFMT, S_IFREG: constants.S_IFREG, S_IFDIR: constants.S_IFDIR, S_IFLNK: constants.S_IFLNK,
      F_OK: constants.F_OK, R_OK: constants.R_OK, W_OK: constants.W_OK, X_OK: constants.X_OK,
      ENOENT: constants.ENOENT, EACCES: constants.EACCES, EEXIST: constants.EEXIST, EAGAIN: constants.EAGAIN, EADDRINUSE: constants.EADDRINUSE, ECONNREFUSED: constants.ECONNREFUSED,
      SIGINT: constants.SIGINT, SIGKILL: constants.SIGKILL, SIGUSR1: constants.SIGUSR1, SIGCHLD: constants.SIGCHLD, SIGTERM: constants.SIGTERM
    }).toEqual({
      O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128,
      O_TRUNC: 512, O_APPEND: 1024, O_NONBLOCK: 2048, O_DIRECTORY: 65536, O_NOFOLLOW: 131072,
      S_IFMT: 61440, S_IFREG: 32768, S_IFDIR: 16384, S_IFLNK: 40960,
      F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
      ENOENT: 2, EACCES: 13, EEXIST: 17, EAGAIN: 11, EADDRINUSE: 98, ECONNREFUSED: 111,
      SIGINT: 2, SIGKILL: 9, SIGUSR1: 10, SIGCHLD: 17, SIGTERM: 15
    })
  })

  it('has defaultCipherList as the shim arranges it, beside defaultCoreCipherList in the table\'s own order and not Node\'s: Node\'s string, a read-only enumerable data property', () => {
    expect(Object.getOwnPropertyDescriptor(constants, 'defaultCipherList')).toEqual({
      value: nodeCrypto.constants.defaultCipherList, writable: false, enumerable: true, configurable: false
    })
    expect(constants.defaultCipherList).toBe(constants.defaultCoreCipherList)
    expect(Object.keys(constants).slice(-2)).toEqual(['defaultCoreCipherList', 'defaultCipherList'])
  })

  it('holds the two cipher lists at the strings Node\'s own crypto.constants carries, which constants.generated.json was edited by hand to hold', () => {
    // Node's `constants` module has `defaultCipherList` only when `crypto` was loaded before it was (it copies crypto's value
    // then), so crypto.constants is the oracle for both; a module that did get it takes the same value.
    expect(constants.defaultCipherList).toBe(nodeCrypto.constants.defaultCipherList)
    expect(constants.defaultCoreCipherList).toBe(nodeCrypto.constants.defaultCoreCipherList)
    for (const name of ['defaultCipherList', 'defaultCoreCipherList']) if (Object.hasOwn(real, name)) expect(constants[name], name).toBe(real[name])
  })

  describe('defaultCipherList, which Node\'s module has only once crypto or tls was loaded before it', () => {
    /** What a fresh Node process answers for `require('constants')`, after requiring the named modules first. */
    function nodeAfter (loaded: string[]): { has: boolean, last: string, descriptor: PropertyDescriptor | undefined } {
      const script = `${loaded.map((name) => `require('${name}');`).join('')}
        const c = require('constants'); const keys = Object.keys(c)
        process.stdout.write(JSON.stringify({ has: 'defaultCipherList' in c, last: keys[keys.length - 1], descriptor: Object.getOwnPropertyDescriptor(c, 'defaultCipherList') }))`
      return JSON.parse(execFileSync(process.execPath, ['--no-warnings', '-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
    }

    it('is in Node\'s module only after crypto or tls loaded, and then as its last key; the shim has it always', () => {
      expect(nodeAfter([]).has).toBe(false)
      for (const first of [['crypto'], ['tls']]) {
        const after = nodeAfter(first)
        expect(after.has, first.join()).toBe(true)
        expect(after.last, first.join()).toBe('defaultCipherList')
        expect(after.descriptor, first.join()).toMatchObject({ value: constants.defaultCipherList, writable: false, enumerable: true, configurable: false })
      }
      expect('defaultCipherList' in constants).toBe(true)
    })

    it('is filed as different in the support table, with a note that says when Node has it', () => {
      const module = supportTable.modules.find((entry) => entry.runtime === 'node' && entry.name === 'constants')
      const row = module?.rows.find((candidate) => candidate.members.includes('defaultCipherList'))
      expect(row?.level).toBe('different')
      expect(row?.members).toEqual(['defaultCipherList'])
      expect(row?.note).toMatch(/crypto/)
      expect(row?.note).toMatch(/tls/)
      expect(row?.note).toMatch(/last key/)
    })
  })

  it('is data, frozen like the rest of the shim\'s constant tables', () => {
    expect(Object.isFrozen(constants)).toBe(true)
    expect(Object.values(constants).every((value) => typeof value === 'number' || typeof value === 'string')).toBe(true)
  })
})
