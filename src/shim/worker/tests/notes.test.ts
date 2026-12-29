// A line the host says of a program crosses to the console of the page that started it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { consoleToParent, notesToParent, sayNote } from '../notes.js'
import type { FromWorker } from '../protocol.js'

const HOOK = Symbol.for('orivon.notes')
afterEach(() => { Reflect.deleteProperty(globalThis, HOOK); vi.restoreAllMocks() })

describe('what the host says of a program', () => {
  it('is told to the parent, each at its level, with the stack of an error', () => {
    const posts: FromWorker[] = []
    const target = { error: () => {}, warn: () => {}, info: () => {}, log: () => {}, debug: () => {} } as Pick<Console, 'error' | 'warn' | 'info' | 'log' | 'debug'>
    consoleToParent((message) => { posts.push(message) }, target)
    const error = new RangeError('too far')
    target.warn('plain', 7)
    target.error('with', error)
    target.info('x'.repeat(100_000))
    expect(posts[0]).toEqual({ type: 'note', level: 'warn', text: 'plain 7' })
    expect(posts[1]).toEqual({ type: 'note', level: 'error', text: `with ${error.stack ?? ''}` })
    expect((posts[2] as { text: string }).text).toHaveLength(16_384)
  })

  it('is printed on the console of a page, at a level it has', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    sayNote({ level: 'warn', text: 'ended by SIGSEGV' })
    sayNote({ level: 'clear' as 'warn', text: '' })
    expect(warned.mock.calls).toEqual([['ended by SIGSEGV']])
  })

  it('goes on from a fork to the page, and is not on the fork\'s console, which is its stderr', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const posts: FromWorker[] = []
    notesToParent((message) => { posts.push(message) })
    sayNote({ level: 'warn', text: 'ended by SIGSEGV' })
    expect(posts).toEqual([{ type: 'note', level: 'warn', text: 'ended by SIGSEGV' }])
    expect(warned).not.toHaveBeenCalled()
  })
})
