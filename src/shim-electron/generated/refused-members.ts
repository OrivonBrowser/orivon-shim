// The members of each object of Electron that this package does not build, which the object answers with a stand-in
// that throws by name. Every other member it lacks reads `undefined`, as on Electron's.
// Do not edit: rewrite with ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts

export const REFUSED_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  '@electron/remote/main': ['isInitialized'],
  nativeImage: ['createMenuSymbol'],
  net: ['WebSocket'],
  protocol: ['getSource', 'registerSource'],
  'session.instance': ['addWordToSpellCheckerDictionary', 'allowNTLMCredentialsForDomains', 'availableSpellCheckerLanguages', 'createInterruptedDownload', 'disableNetworkEmulation', 'enableNetworkEmulation', 'extensions', 'flushStorageData', 'getAllExtensions', 'getExtension', 'getPreloadScripts', 'getPreloads', 'getSpellCheckerLanguages', 'isSpellCheckerEnabled', 'loadExtension', 'netLog', 'preconnect', 'registerPreloadScript', 'removeExtension', 'removeWordFromSpellCheckerDictionary', 'serviceWorkers', 'setBluetoothPairingHandler', 'setCertificateVerifyProc', 'setCodeCachePath', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler', 'setPreloads', 'setSSLConfig', 'setSpellCheckerDictionaryDownloadURL', 'setSpellCheckerEnabled', 'setSpellCheckerLanguages', 'setUSBProtectedClassesHandler', 'spellCheckerEnabled', 'unregisterPreloadScript'],
  webContents: ['fromDevToolsTargetId', 'fromFrame'],
  webFrame: ['findFrameByName', 'findFrameByRoutingId', 'findFrameByToken', 'firstChild', 'frameToken', 'getFrameForSelector', 'getWordSuggestions', 'insertText', 'isWordMisspelled', 'nextSibling', 'opener', 'parent', 'routingId', 'setIsolatedWorldInfo', 'setVisualZoomLevelLimits', 'top']
}
