// A setting that would protect the person and is not applied says so, once, in the console.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { withRows } from '../inert.js'
import { SUPPORT_ROWS, levelOf } from '../support-rows.js'

const members = ['session.setCertificateVerifyProc', 'session.setSSLConfig', 'app.configureHostResolver', 'webContents.setWebRTCIPHandlingPolicy']

const built = (): Record<string, (value?: unknown) => unknown> => {
  class Contents {}
  class Session {}
  const app: Record<string, unknown> = {}
  const parts = { app: { app }, ipc: { ipcMain: {}, ipcRenderer: {} }, windows: { tab: new Contents(), ipcRenderer: {}, BrowserWindow: class {}, BaseWindow: class {} } }
  const rows = SUPPORT_ROWS.filter((row) => members.includes(row.api))
  const given = withRows([() => ({ session: { defaultSession: new Session() } }) as never], rows, [])(parts as never) as unknown as { session: { defaultSession: Record<string, any> } }
  return {
    'session.setCertificateVerifyProc': given.session.defaultSession.setCertificateVerifyProc,
    'session.setSSLConfig': given.session.defaultSession.setSSLConfig,
    'app.configureHostResolver': app.configureHostResolver as never,
    'webContents.setWebRTCIPHandlingPolicy': (Contents.prototype as any).setWebRTCIPHandlingPolicy
  }
}

describe('a protection the shim does not apply', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('is filed under security', () => {
    expect(SUPPORT_ROWS.filter((row) => members.includes(row.api)).map((row) => levelOf(row))).toEqual(members.map(() => 'security'))
  })

  it('is said once when one is asked for, and the app goes on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const [api, set] of Object.entries(built())) {
      warn.mockClear()
      expect(set(() => {})).toBeUndefined()
      set(() => {})
      expect(warn.mock.calls.map(([said]) => String(said).includes(api))).toEqual([true])
    }
  })

  it('says nothing where none is asked for', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const set of Object.values(built())) {
      set(null)
      set('default')
      set()
    }
    expect(warn).not.toHaveBeenCalled()
  })
})
