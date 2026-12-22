import { expect } from 'vitest'

// The system the page under test runs on: Linux, on every machine the tests run on. `fs` and the WASI hosts read
// `navigator.platform` to keep Windows' and macOS' own rules (fs/host-system.ts), and Node answers that of the machine. A
// test of one of those rules names its system with `vi.stubGlobal('navigator', ...)`.

//
// The WASI host's tests are left the machine's own: its programs work on a stand-in disk that is the machine's, and the
// host must keep that system's rules for what they see there to be Linux's.

if (!/[\\/]wasix[\\/]/.test(expect.getState().testPath ?? '')) {
  Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true })
}
