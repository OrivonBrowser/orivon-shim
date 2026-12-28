// The words added to a persistent session's spell checker dictionary, kept in the app's private files across runs, as
// Electron keeps its `Custom Dictionary.txt`. The browser's own spell checker learns none of them.

import { nothingKept, type CookieStorage } from './session-cookies.js'

export interface SpellWords {
  add: (word: string) => boolean
  remove: (word: string) => boolean
  list: () => Promise<string[]>
}

/** `storage`: the session's file of words, `undefined` for a session kept in memory, which takes none. */
export function createSpellWords (storage: CookieStorage | undefined, report: (error: unknown) => void): SpellWords {
  const words = new Set<string>()
  const removed = new Set<string>()
  let loading: Promise<void> | undefined
  let loaded = false
  let saving = Promise.resolve()

  /** Rejects where the file is there and cannot be read, and reads again when next asked, so it is not written over. */
  const load = (): Promise<void> => loading ??= (async () => {
    try {
      for (const word of (await storage?.load() ?? '').split('\n')) if (word !== '' && !removed.has(word)) words.add(word)
    } catch (error) {
      if (!nothingKept(error)) { loading = undefined; throw error }
    }
    loaded = true
  })()
  /** For a caller that only wants what can be read now. */
  const tried = async (): Promise<void> => { await load().catch(() => {}) }
  const save = (): void => {
    saving = saving.then(load).then(async () => { await storage?.save([...words].join('\n')) }).catch(report)
  }

  return {
    add (word) {
      if (typeof word !== 'string') throw new TypeError('addWordToSpellCheckerDictionary: the word must be a string')
      if (storage === undefined || word === '' || word.trim() !== word || words.has(word)) return false
      void tried()
      removed.delete(word)
      words.add(word)
      save()
      return true
    },
    remove (word) {
      if (storage === undefined) return false
      void tried()
      // Before the file is read, a word of an earlier run is not known to be there.
      const had = words.delete(word) || !loaded
      removed.add(word)
      if (had) save()
      return had
    },
    list: async () => {
      await tried()
      return [...words]
    }
  }
}
