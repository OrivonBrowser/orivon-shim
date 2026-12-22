// The members of each object of Electron that this package does not build, which the object answers with a stand-in
// that throws by name. Every other member it lacks reads `undefined`, as on Electron's.
// Do not edit: rewrite with ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts

export const REFUSED_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  '@electron/remote/main': ['isInitialized'],
  clipboard: ['availableFormats', 'clear', 'has', 'read', 'readBuffer', 'readHTML', 'readImage', 'readRTF', 'selection', 'write', 'writeBuffer', 'writeHTML', 'writeImage', 'writeRTF'],
  nativeImage: ['createMenuSymbol'],
  net: ['WebSocket', 'request', 'resolveHost'],
  powerMonitor: ['onBatteryPower'],
  protocol: ['getSource', 'interceptBufferProtocol', 'interceptFileProtocol', 'interceptHttpProtocol', 'interceptStreamProtocol', 'interceptStringProtocol', 'isProtocolIntercepted', 'isProtocolRegistered', 'registerBufferProtocol', 'registerFileProtocol', 'registerHttpProtocol', 'registerSource', 'registerStreamProtocol', 'registerStringProtocol', 'uninterceptProtocol', 'unregisterProtocol'],
  safeStorage: ['getSelectedStorageBackend', 'setUsePlainTextEncryption'],
  screen: ['dipToScreenPoint', 'dipToScreenRect', 'screenToDipPoint', 'screenToDipRect'],
  'session.instance': ['addWordToSpellCheckerDictionary', 'allowNTLMCredentialsForDomains', 'availableSpellCheckerLanguages', 'clearAuthCache', 'clearCache', 'clearCodeCaches', 'clearHostResolverCache', 'clearSharedDictionaryCache', 'clearSharedDictionaryCacheForIsolationKey', 'createInterruptedDownload', 'disableNetworkEmulation', 'downloadURL', 'enableNetworkEmulation', 'extensions', 'flushStorageData', 'forceReloadProxyConfig', 'getAllExtensions', 'getBlobData', 'getCacheSize', 'getExtension', 'getPreloadScripts', 'getPreloads', 'getSharedDictionaryInfo', 'getSharedDictionaryUsageInfo', 'getSpellCheckerLanguages', 'getStoragePath', 'isSpellCheckerEnabled', 'listWordsInSpellCheckerDictionary', 'loadExtension', 'netLog', 'preconnect', 'registerPreloadScript', 'removeExtension', 'removeWordFromSpellCheckerDictionary', 'resolveHost', 'resolveProxy', 'serviceWorkers', 'setBluetoothPairingHandler', 'setCertificateVerifyProc', 'setCodeCachePath', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler', 'setDownloadPath', 'setPermissionCheckHandler', 'setPermissionRequestHandler', 'setPreloads', 'setProxy', 'setSSLConfig', 'setSpellCheckerDictionaryDownloadURL', 'setSpellCheckerEnabled', 'setSpellCheckerLanguages', 'setUSBProtectedClassesHandler', 'spellCheckerEnabled', 'storagePath', 'unregisterPreloadScript'],
  shell: ['beep', 'openPath', 'readShortcutLink', 'showItemInFolder', 'writeShortcutLink'],
  webContents: ['fromDevToolsTargetId', 'fromFrame'],
  webFrame: ['clearCache', 'findFrameByName', 'findFrameByRoutingId', 'findFrameByToken', 'firstChild', 'frameToken', 'getFrameForSelector', 'getResourceUsage', 'getWordSuggestions', 'insertText', 'isWordMisspelled', 'nextSibling', 'opener', 'parent', 'routingId', 'setIsolatedWorldInfo', 'setSpellCheckProvider', 'setVisualZoomLevelLimits', 'top']
}
