// The directory a child starts in (directory.ts) and the script a path names from there (module-address.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { childDirectory, processDirectory } from '../directory.js'
import { moduleAddress } from '../module-address.js'
import { preopensFor } from '../spawn.js'

const inDirectory = (directory: string): void => { vi.stubGlobal('process', { cwd: () => directory }) }
const addressOf = (path: string | URL, cwd?: string): unknown => moduleAddress(path, cwd, 'https://app.test', 'child_process.fork', 'a forked module')

afterEach(() => { vi.unstubAllGlobals() })

describe('a child\'s directory', () => {
  it('is its parent\'s, a relative one read against it, and the app\'s root where the parent stands outside the app\'s files', () => {
    inDirectory('/orivon/app/a')
    expect([processDirectory(), childDirectory(undefined), childDirectory('b'), childDirectory('/orivon/app/d')])
      .toEqual(['/orivon/app/a', '/orivon/app/a', '/orivon/app/a/b', '/orivon/app/d'])
    expect(preopensFor(childDirectory('b'))['.']).toBe('/orivon/app/a/b')
    inDirectory('/elsewhere')
    expect(processDirectory()).toBe('/orivon/app')
  })

  it('loads the script the site serves at that place', () => {
    const found = { url: 'https://app.test/a/child.js', built: false, file: '/orivon/app/a/child.js' }
    expect(addressOf('/orivon/app/a/child.js')).toEqual(found)
    expect(addressOf('./child.js', '/orivon/app/a')).toEqual(found)
    expect(addressOf(new URL('file:///orivon/app/a/child.js'))).toEqual(found)
  })
})
