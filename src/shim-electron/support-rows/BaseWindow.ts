// The support rows of `BaseWindow`.

import { each, of, type SupportRow } from '../support-row.ts'
import * as BrowserWindow from './BrowserWindow.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A window with no page'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'BaseWindow', 'A window with no page of its own, which draws its `contentView`. The first window of an app is the tab, ' +
    'whose views are drawn over it; a later one is painted inside the tab, with the members of `BrowserWindow` that need no page. ' +
    '`getAllWindows` answers every window, `BrowserWindow`s among them.', 'a painted window with no page')
]

/** What Electron declares on a `BaseWindow`: each is a `BrowserWindow`'s too, whose row says what it does. */
const SHARED = new Set(('addTabbedWindow blur center close closeFilePreview destroy flashFrame focus getAccentColor getBackgroundColor getBounds getChildWindows getContentBounds getContentSize getContentView getMaximumSize getMediaSourceId getMinimumSize getNativeWindowHandle getNormalBounds getOpacity getParentWindow getPosition getRepresentedFilename getSize getTitle getWindowButtonPosition hasShadow hide hookWindowMessage invalidateShadow isAlwaysOnTop isClosable isContentProtected isDestroyed isDocumentEdited isEnabled isFocusable isFocused isFullScreen isFullScreenable isHiddenInMissionControl isKiosk isMaximizable isMaximized isMenuBarAutoHide isMenuBarVisible isMinimizable isMinimized isModal isMovable isNormal isResizable isSimpleFullScreen isSnapped isTabletMode isVisible isVisibleOnAllWorkspaces isWindowMessageHooked maximize mergeAllWindows minimize moveAbove moveTabToNewWindow moveTop previewFile removeMenu restore selectNextTab selectPreviousTab setAccentColor setAlwaysOnTop setAppDetails setAspectRatio setAutoHideCursor setAutoHideMenuBar setBackgroundColor setBackgroundMaterial setBounds setClosable setContentBounds setContentProtection setContentSize setContentView setDocumentEdited setEnabled setFocusable setFullScreen setFullScreenable setHasShadow setHiddenInMissionControl setIcon setIgnoreMouseEvents setKiosk setMaximizable setMaximumSize setMenu setMenuBarVisibility setMinimizable setMinimumSize setMovable setOpacity setOverlayIcon setParentWindow setPosition setProgressBar setRepresentedFilename setResizable setShape setSheetOffset setSimpleFullScreen setSize setSkipTaskbar setThumbarButtons setThumbnailClip setThumbnailToolTip setTitle setTitleBarOverlay setTouchBar setVibrancy setVisibleOnAllWorkspaces setWindowButtonPosition setWindowButtonVisibility show showAllTabs showInactive toggleTabBar unhookAllWindowMessages unhookWindowMessage unmaximize accessibleTitle autoHideMenuBar closable contentView documentEdited excludedFromShownWindowsMenu focusable fullScreen fullScreenable id kiosk maximizable menuBarVisible minimizable movable representedFilename resizable shadow simpleFullScreen snapped tabbingIdentifier title visibleOnAllWorkspaces').split(' '))

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...BrowserWindow.MEMBERS
    .filter((row) => row.kind === 'instance' && SHARED.has(row.api.slice('BrowserWindow.'.length)))
    .map((row) => ({ ...row, api: row.api.replace('BrowserWindow.', 'BaseWindow.') })),
  ...of('BaseWindow')('different', 'getAllWindows getFocusedWindow fromId', 'Answer among the windows the app constructed: the tab first, then ' +
    'the later ones.', 'answers among the tab and its later windows'),
  ...of('BaseWindow')('works', 'clearPersistedState', 'Does nothing: no state of a window is saved, as on Linux.', '')
]

/** What Electron declares on a `BaseWindow`: each is a `BrowserWindow`'s too, whose row says what it does. */
const SHARED = new Set(('addTabbedWindow blur center close closeFilePreview destroy flashFrame focus getAccentColor getBackgroundColor getBounds getChildWindows getContentBounds getContentSize getContentView getMaximumSize getMediaSourceId getMinimumSize getNativeWindowHandle getNormalBounds getOpacity getParentWindow getPosition getRepresentedFilename getSize getTitle getWindowButtonPosition hasShadow hide hookWindowMessage invalidateShadow isAlwaysOnTop isClosable isContentProtected isDestroyed isDocumentEdited isEnabled isFocusable isFocused isFullScreen isFullScreenable isHiddenInMissionControl isKiosk isMaximizable isMaximized isMenuBarAutoHide isMenuBarVisible isMinimizable isMinimized isModal isMovable isNormal isResizable isSimpleFullScreen isSnapped isTabletMode isVisible isVisibleOnAllWorkspaces isWindowMessageHooked maximize mergeAllWindows minimize moveAbove moveTabToNewWindow moveTop previewFile removeMenu restore selectNextTab selectPreviousTab setAccentColor setAlwaysOnTop setAppDetails setAspectRatio setAutoHideCursor setAutoHideMenuBar setBackgroundColor setBackgroundMaterial setBounds setClosable setContentBounds setContentProtection setContentSize setContentView setDocumentEdited setEnabled setFocusable setFullScreen setFullScreenable setHasShadow setHiddenInMissionControl setIcon setIgnoreMouseEvents setKiosk setMaximizable setMaximumSize setMenu setMenuBarVisibility setMinimizable setMinimumSize setMovable setOpacity setOverlayIcon setParentWindow setPosition setProgressBar setRepresentedFilename setResizable setShape setSheetOffset setSimpleFullScreen setSize setSkipTaskbar setThumbarButtons setThumbnailClip setThumbnailToolTip setTitle setTitleBarOverlay setTouchBar setVibrancy setVisibleOnAllWorkspaces setWindowButtonPosition setWindowButtonVisibility show showAllTabs showInactive toggleTabBar unhookAllWindowMessages unhookWindowMessage unmaximize accessibleTitle autoHideMenuBar closable contentView documentEdited excludedFromShownWindowsMenu focusable fullScreen fullScreenable id kiosk maximizable menuBarVisible minimizable movable representedFilename resizable shadow simpleFullScreen snapped tabbingIdentifier title visibleOnAllWorkspaces').split(' '))

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...BrowserWindow.MEMBERS
    .filter((row) => row.kind === 'instance' && SHARED.has(row.api.slice('BrowserWindow.'.length)))
    .map((row) => ({ ...row, api: row.api.replace('BrowserWindow.', 'BaseWindow.') })),
  ...of('BaseWindow')('different', 'getAllWindows getFocusedWindow fromId', 'Answer among the windows the app constructed: the tab first, then ' +
    'the later ones.', 'answers among the tab and its later windows'),
  ...of('BaseWindow')('works', 'clearPersistedState', 'Does nothing: no state of a window is saved, as on Linux.', '')
]

/** What Electron declares on a `BaseWindow`: each is a `BrowserWindow`'s too, whose row says what it does. */
const SHARED = new Set(('addTabbedWindow blur center close closeFilePreview destroy flashFrame focus getAccentColor getBackgroundColor getBounds getChildWindows getContentBounds getContentSize getContentView getMaximumSize getMediaSourceId getMinimumSize getNativeWindowHandle getNormalBounds getOpacity getParentWindow getPosition getRepresentedFilename getSize getTitle getWindowButtonPosition hasShadow hide hookWindowMessage invalidateShadow isAlwaysOnTop isClosable isContentProtected isDestroyed isDocumentEdited isEnabled isFocusable isFocused isFullScreen isFullScreenable isHiddenInMissionControl isKiosk isMaximizable isMaximized isMenuBarAutoHide isMenuBarVisible isMinimizable isMinimized isModal isMovable isNormal isResizable isSimpleFullScreen isSnapped isTabletMode isVisible isVisibleOnAllWorkspaces isWindowMessageHooked maximize mergeAllWindows minimize moveAbove moveTabToNewWindow moveTop previewFile removeMenu restore selectNextTab selectPreviousTab setAccentColor setAlwaysOnTop setAppDetails setAspectRatio setAutoHideCursor setAutoHideMenuBar setBackgroundColor setBackgroundMaterial setBounds setClosable setContentBounds setContentProtection setContentSize setContentView setDocumentEdited setEnabled setFocusable setFullScreen setFullScreenable setHasShadow setHiddenInMissionControl setIcon setIgnoreMouseEvents setKiosk setMaximizable setMaximumSize setMenu setMenuBarVisibility setMinimizable setMinimumSize setMovable setOpacity setOverlayIcon setParentWindow setPosition setProgressBar setRepresentedFilename setResizable setShape setSheetOffset setSimpleFullScreen setSize setSkipTaskbar setThumbarButtons setThumbnailClip setThumbnailToolTip setTitle setTitleBarOverlay setTouchBar setVibrancy setVisibleOnAllWorkspaces setWindowButtonPosition setWindowButtonVisibility show showAllTabs showInactive toggleTabBar unhookAllWindowMessages unhookWindowMessage unmaximize accessibleTitle autoHideMenuBar closable contentView documentEdited excludedFromShownWindowsMenu focusable fullScreen fullScreenable id kiosk maximizable menuBarVisible minimizable movable representedFilename resizable shadow simpleFullScreen snapped tabbingIdentifier title visibleOnAllWorkspaces').split(' '))

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...BrowserWindow.MEMBERS
    .filter((row) => row.kind === 'instance' && SHARED.has(row.api.slice('BrowserWindow.'.length)))
    .map((row) => ({ ...row, api: row.api.replace('BrowserWindow.', 'BaseWindow.') })),
  ...of('BaseWindow')('different', 'getAllWindows getFocusedWindow fromId', 'Answer among the windows the app constructed: the tab first, then ' +
    'the later ones.', 'answers among the tab and its later windows'),
  ...of('BaseWindow')('works', 'clearPersistedState', 'Does nothing: no state of a window is saved, as on Linux.', '')
]
