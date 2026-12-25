// Where the app's source tree is (app-paths.ts), as a built app's runtime registers it.

import { afterEach, describe, expect, it } from 'vitest'
import { appRoot, setAppRoot } from '../app-paths.js'
import * as os from '../polyfills/os.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../virtual-root.js'

afterEach(() => { setAppRoot(undefined) })

describe('the app\'s source root', () => {
  it('is the virtual root until a runtime registers one, and again once it is taken away', () => {
    expect(appRoot()).toBe(VIRTUAL_ROOT)
    setAppRoot('/orivon/app/.orivon/install/app')
    expect(appRoot()).toBe('/orivon/app/.orivon/install/app')
    setAppRoot(undefined)
    expect(appRoot()).toBe(VIRTUAL_ROOT)
  })

  it('moves neither os.homedir() nor os.tmpdir()', () => {
    setAppRoot('/orivon/app/.orivon/install/app')
    expect([os.homedir(), os.tmpdir()]).toEqual([VIRTUAL_ROOT, VIRTUAL_TMPDIR])
  })
})
