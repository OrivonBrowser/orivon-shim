// The members of `app` and of a session that no part builds: the ones Linux has, answering what a page can know, and
// the ones only macOS or Windows has, which read `undefined` (the facts case `exports-names.cjs`).

/** What `app` has on macOS or Windows and not on Linux. */
export const APP_ABSENT = [
  'configureWebAuthn', 'getCurrentActivityType', 'getJumpListSettings', 'invalidateCurrentActivity', 'isActive', 'isHidden', 'isInApplicationsFolder',
  'isSecureKeyboardEntryEnabled', 'moveToApplicationsFolder', 'resignCurrentActivity', 'runningUnderARM64Translation', 'toastActivatorCLSID', 'setActivationPolicy', 'setJumpList',
  'setSecureKeyboardEntryEnabled', 'setToastActivatorCLSID', 'setUserActivity', 'showEmojiPanel', 'startAccessingSecurityScopedResource',
  'startAppShimServer', 'stopAppShimServer', 'updateCurrentActivity'
] as const

interface SessionShape { setProxy?: (config: object) => Promise<void>, resolveProxy?: (url: string) => Promise<string> }

export interface MenuModule { getApplicationMenu: () => unknown, setApplicationMenu: (menu: unknown) => void }

export function addAppMembers (app: object, defaultSession: () => unknown, menu: () => MenuModule): void {
  const members: Record<string, unknown> = {
    getAccessibilitySupportFeatures: () => [],
    getApplicationNameForProtocol: () => '',
    // What Linux answers where no desktop file handles the address.
    getApplicationInfoForProtocol: () => Promise.reject(new Error('Unable to retrieve installation path to app')),
    // The default session's, which is `DIRECT` with no proxy set: a page does not know the route Orivon takes.
    resolveProxy: async (url: string) => (await (defaultSession() as SessionShape | undefined)?.resolveProxy?.(url)) ?? 'DIRECT',
    setProxy: async (config: object) => {
      const session = defaultSession() as SessionShape | undefined
      await session?.setProxy?.(config)
    }
  }
  const holder = app as Record<string, unknown>
  for (const [name, member] of Object.entries(members)) if (!(name in holder)) holder[name] = member
  for (const name of APP_ABSENT) if (!(name in holder)) holder[name] = undefined
  const accessor = (get: () => unknown, set: (value: unknown) => void): PropertyDescriptor => ({ configurable: true, enumerable: true, get, set })
  if (!('applicationMenu' in holder)) {
    Object.defineProperties(holder, {
      applicationMenu: accessor(() => menu().getApplicationMenu(), (value) => { menu().setApplicationMenu(value) }),
      // The browser's accessibility support is the person's: nothing tells a page whether it is on.
      accessibilitySupportEnabled: accessor(() => false, () => {})
    })
  }
}

/** The members a session answers from what the shim holds of it, put where every session of the module finds them. */
export function addSessionMembers<T> (session: T): T {
  const one = (session as { defaultSession?: object } | undefined)?.defaultSession
  if (one === undefined) return session
  const shared = Object.getPrototypeOf(one) as Record<string, unknown> | null
  const holder = shared === null || shared === Object.prototype ? one as Record<string, unknown> : shared
  const nothing = async (): Promise<void> => {}
  const members: Record<string, unknown> = {
    // No shared dictionary and no spelling words of the app's are kept.
    clearSharedDictionaryCache: nothing,
    clearSharedDictionaryCacheForIsolationKey: nothing,
    getCacheSize: async () => 0,
    getSharedDictionaryInfo: async () => [],
    getSharedDictionaryUsageInfo: async () => [],
    listWordsInSpellCheckerDictionary: async () => [],
    // No request body of the shim's is a blob of the session's, so no identifier names one.
    getBlobData: () => Promise.reject(new Error('Could not get blob data handle'))
  }
  for (const [name, member] of Object.entries(members)) if (!(name in holder)) holder[name] = member
  return session
}
