// The session's parts answer as a running Electron does where its type file does not say (`tests/facts/session.cjs`).

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { downloadName } from '../download-item.js'
import { createSession } from '../session.js'

const facts = (JSON.parse(readFileSync(new URL('../../../scripts/data/electron-facts.json', import.meta.url), 'utf8')) as { facts: { session: Record<string, any> } }).facts.session

describe('as Electron does', () => {
  const session = createSession({ userAgent: () => '', fetchOf: () => async () => new Response(''), protocol: () => ({}) })
  const refused = (path: string): string | undefined => { try { session.fromPath(path); return undefined } catch (error) { return (error as Error).message } }

  it('fromPath refuses an empty and a relative path in its words, and answers a persistent session', () => {
    expect([refused(''), refused('a/b')]).toEqual([facts.fromPath.empty.error, facts.fromPath.relative.error])
    expect(session.fromPath('/a').isPersistent()).toBe(facts.fromPath.absolute.persistent)
    expect(session.fromPartition('m').storagePath).toBe(facts.fromPath.memory)
  })

  it('names a download of a blob by its link and of a data address by its type', () => {
    expect(downloadName('blob:https://a/1', '', 'note.txt', 'text/plain')).toBe(facts.blob.first.filename)
    expect(downloadName('data:text/plain,hi', '', undefined, 'text/plain')).toBe(facts.fromContents.first.filename)
  })

  it('ends a prevented download and a cancelled one as cancelled, and a setProxy of the own route resolves', () => {
    expect([facts.prevented.done, facts.cancelled.done]).toEqual(['cancelled', 'cancelled'])
    expect(Object.values(facts.setProxy).every((answer) => !('error' in (answer as object)))).toBe(true)
    expect(facts.afterClear).toEqual({ session: null, local: null })
  })
})
