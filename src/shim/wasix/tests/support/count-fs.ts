// Counts the calls a site pays for: each orivon.fs call that names a path. Calls on an open handle are free.

import type { Orivon } from '../../../../contracts/capability-api.js'

export interface Counted {
  /** Calls by name, and by name and path in `paths`. */
  readonly kinds: Map<string, number>
  readonly paths: string[]
  readonly over: (fs: Orivon['fs']) => Orivon['fs']
  total: () => number
  reset: () => void
}

export function countFs (): Counted {
  const kinds = new Map<string, number>()
  const paths: string[] = []
  return {
    kinds,
    paths,
    over: (fs) => new Proxy(fs, {
      get: (object, name) => {
        const member = Reflect.get(object, name) as unknown
        if (typeof member !== 'function') return member
        return async (...args: unknown[]) => {
          kinds.set(String(name), (kinds.get(String(name)) ?? 0) + 1)
          paths.push(`${String(name)} ${args.filter((each) => typeof each === 'string').join(' ')}`)
          return await (member as (...a: unknown[]) => unknown).apply(object, args)
        }
      }
    }),
    total: () => [...kinds.values()].reduce((sum, each) => sum + each, 0),
    reset: () => { kinds.clear(); paths.length = 0 }
  }
}
