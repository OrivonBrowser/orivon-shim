// The exports of `electron` that act on macOS and Windows, or on nothing a page has: each as Electron on Linux has it
// (the facts cases `exports-names.cjs` and `exports-classes.cjs`). A member Linux has not reads `undefined`; a class
// Linux has constructs and does nothing.

import { EventEmitter } from './emitter.js'
import type { NativeImage as NativeImageLike } from './native-image.js'
import { PAINT_IMAGE, type ViewLike } from './web-contents-view.js'

/** What `systemPreferences` has on macOS or Windows and not on Linux. */
export const SYSTEM_PREFERENCES_ABSENT = [
  'askForMediaAccess', 'canPromptTouchID', 'getColor', 'getEffectiveAppearance', 'getMediaAccessStatus', 'getSystemColor', 'getUserDefault',
  'isAeroGlassEnabled', 'isDarkMode', 'isHighContrastColorScheme', 'isSwipeTrackingFromScrollEventsEnabled', 'isTrustedAccessibilityClient',
  'postLocalNotification', 'postNotification', 'postWorkspaceNotification', 'promptTouchID', 'registerDefaults', 'removeUserDefault', 'setUserDefault',
  'subscribeLocalNotification', 'subscribeNotification', 'subscribeWorkspaceNotification', 'unsubscribeLocalNotification',
  'unsubscribeNotification', 'unsubscribeWorkspaceNotification', 'accessibilityDisplayShouldReduceTransparency', 'effectiveAppearance'
] as const

export interface PlatformRealm {
  readonly matchMedia?: ((query: string) => { readonly matches: boolean }) | undefined
  readonly WebSocket?: unknown
}

/** An emitter whose names in `absent` read `undefined`, as they do on Linux. */
function emitterWithout (absent: readonly string[]): EventEmitter & Record<string, unknown> {
  const emitter = new EventEmitter() as EventEmitter & Record<string, unknown>
  for (const name of absent) emitter[name] = undefined
  return emitter
}

/** A class that keeps what it was given under the options' own names, as a `TouchBar` item does. */
function keeper (name: string): new (options?: object) => object {
  const made = class {
    constructor (options?: object) { Object.assign(this, options) }
  }
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  return made
}

const TOUCH_BAR_ITEMS = ['TouchBarButton', 'TouchBarColorPicker', 'TouchBarGroup', 'TouchBarLabel', 'TouchBarOtherItemsProxy', 'TouchBarPopover',
  'TouchBarScrubber', 'TouchBarSegmentedControl', 'TouchBarSlider', 'TouchBarSpacer'] as const

export function createPlatformExports (realm: PlatformRealm, View: (new () => object) | undefined): Record<string, unknown> {
  const reduced = (): boolean => realm.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

  const systemPreferences = emitterWithout(SYSTEM_PREFERENCES_ABSENT)
  // No accent colour is read: what a desktop with none answers, `''`.
  systemPreferences.getAccentColor = () => ''
  systemPreferences.getAnimationSettings = () => {
    const prefersReducedMotion = reduced()
    return { shouldRenderRichAnimation: !prefersReducedMotion, scrollAnimationsEnabledBySystem: !prefersReducedMotion, prefersReducedMotion }
  }

  // Linux has these three of the store's: no payment can be made and there is no receipt.
  const inAppPurchase = emitterWithout(['finishAllTransactions', 'finishTransactionByDate', 'getProducts', 'restoreCompletedTransactions'])
  inAppPurchase.canMakePayments = () => false
  inAppPurchase.getReceiptURL = () => ''
  inAppPurchase.purchaseProduct = async () => { throw new Error('The inAppPurchase module can only be used on macOS') }

  class ShareMenu {
    popup (_options?: unknown): void {}
    closePopup (_window?: unknown): void {}
  }

  class TouchBar {
    escapeItem: unknown = null
    constructor (options?: { escapeItem?: unknown }) { this.escapeItem = options?.escapeItem ?? null }
  }
  for (const name of TOUCH_BAR_ITEMS) (TouchBar as unknown as Record<string, unknown>)[name] = keeper(name)

  const exports: Record<string, unknown> = {
    systemPreferences,
    inAppPurchase,
    pushNotifications: emitterWithout(['registerForAPNSNotifications', 'unregisterForAPNSNotifications']),
    ShareMenu,
    TouchBar,
    WebSocket: realm.WebSocket ?? (globalThis as { WebSocket?: unknown }).WebSocket,
    parentPort: undefined,
    IpcMainServiceWorker: undefined
  }
  if (View !== undefined) {
    const Base = View as new () => object
    exports.ImageView = class ImageView extends Base {
      setImage (image?: unknown): void {
        const given = image as Partial<NativeImageLike> | null | undefined
        if (typeof given?.toDataURL !== 'function' || typeof given.getSize !== 'function') throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(image))
        const { width, height } = given.getSize()
        const paint = (this as unknown as Partial<Pick<ViewLike, typeof PAINT_IMAGE>>)[PAINT_IMAGE]
        const scaleFactor = (realm as { devicePixelRatio?: number }).devicePixelRatio ?? 1
        paint?.call(this, width > 0 && height > 0 ? { url: given.toDataURL({ scaleFactor }), width, height } : undefined)
      }
    }
  }
  return exports
}
