// The members of each object of Electron that this package does not build, which the object answers with a stand-in
// that throws by name. Every other member it lacks reads `undefined`, as on Electron's.
// Do not edit: rewrite with ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts

export const REFUSED_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  '@electron/remote/main': ['isInitialized'],
  nativeImage: ['createMenuSymbol'],
  net: ['WebSocket'],
  'session.instance': ['allowNTLMCredentialsForDomains', 'createInterruptedDownload', 'disableNetworkEmulation', 'enableNetworkEmulation', 'flushStorageData', 'getSpellCheckerLanguages', 'preconnect', 'setBluetoothPairingHandler', 'setCertificateVerifyProc', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler', 'setSSLConfig', 'setSpellCheckerLanguages', 'setUSBProtectedClassesHandler'],
  webFrame: ['setVisualZoomLevelLimits']
}
