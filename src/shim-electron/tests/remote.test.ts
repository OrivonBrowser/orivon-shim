// `@electron/remote` and `electron.remote`: main and the page share one realm, so the remote module is the `electron`
// module itself, and the main side's setup has nothing to set up.

import { describe, expect, it } from 'vitest'
import { createRemoteMain, REMOTE_MAIN_SPECIFIER, REMOTE_SPECIFIERS } from '../remote.js'
import { createElectronRuntime, type ElectronModule } from '../runtime.js'
import { FAKE_FACTORIES, fakeEnv, manualTasks } from './support/seam-fakes.js'

function electronRuntime (): ReturnType<typeof createElectronRuntime> {
  return createElectronRuntime(fakeEnv(manualTasks(), [], { global: { process: { versions: {}, argv: [], execPath: '', env: {}, platform: 'linux' } } }), FAKE_FACTORIES)
}

describe('@electron/remote', () => {
  it('is the electron module, by both of its specifiers, and so is electron.remote', () => {
    const runtime = electronRuntime()
    const electron = runtime.require('electron') as ElectronModule
    expect(REMOTE_SPECIFIERS).toEqual(['@electron/remote', '@electron/remote/renderer'])
    for (const specifier of REMOTE_SPECIFIERS) expect(runtime.require(specifier)).toBe(electron)
    expect(electron.remote).toBe(electron)
    expect(electron.remote.remote.app).toBe(runtime.parts.app.app)
    expect(Object.hasOwn(electron, 'remote')).toBe(true)
  })

  it('its main side answers initialize and enable, which do nothing, and names the one it does not build', () => {
    const runtime = electronRuntime()
    expect(REMOTE_MAIN_SPECIFIER).toBe('@electron/remote/main')
    const main = runtime.require('@electron/remote/main') as Record<string, (...args: unknown[]) => unknown>
    expect(main.initialize?.()).toBeUndefined()
    expect(main.enable?.(runtime.parts.windows.tab)).toBeUndefined()
    let error: { name?: string, api?: string } = {}
    try { main.isInitialized?.() } catch (caught) { error = caught as typeof error }
    expect(error).toMatchObject({ name: 'ElectronShimError', api: '@electron/remote/main.isInitialized' })
    expect(main.isRemoteEnabled).toBeUndefined()
    expect(createRemoteMain()).not.toBe(main)
  })
})
