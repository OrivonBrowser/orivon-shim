// `Page.*`, `Browser.getVersion` and the user agent overrides: what the `webContents` itself can do.

import { refuse } from '../errors.js'
import type { CdpEnv, Command, FrameLike } from './types.js'

export interface PageCommands {
  readonly commands: Record<string, Command>
  /** Runs the scripts `Page.addScriptToEvaluateOnNewDocument` was given, before any script of a page that loads. */
  newDocument (): void
  reset (): void
}

export function pageCommands (env: CdpEnv): PageCommands {
  const scripts = new Map<string, string>()
  let made = 0
  const tree = (frame: FrameLike, parentId?: string): Record<string, unknown> => ({
    frame: { id: frame.frameToken, ...(parentId === undefined ? {} : { parentId }), loaderId: frame.frameToken, name: frame.name, url: frame.url, securityOrigin: frame.origin, mimeType: 'text/html' },
    ...(frame.frames.length === 0 ? {} : { childFrames: frame.frames.map((each) => tree(each, frame.frameToken)) })
  })
  const userAgent: Command = (params) => {
    env.contents.setUserAgent(String(params.userAgent))
    const navigator = env.page()?.navigator
    if (navigator !== undefined) Object.defineProperty(navigator, 'userAgent', { configurable: true, enumerable: true, get: () => String(params.userAgent) })
    return {}
  }
  return {
    commands: {
      'Page.navigate': async (params) => {
        await env.contents.loadURL(String(params.url))
        return { frameId: env.contents.mainFrame.frameToken }
      },
      'Page.reload': () => { env.contents.reload(); return {} },
      'Page.bringToFront': () => { env.contents.focus(); return {} },
      'Page.getFrameTree': () => ({ frameTree: tree(env.contents.mainFrame) }),
      'Page.getNavigationHistory': () => ({
        currentIndex: env.contents.navigationHistory.getActiveIndex(),
        entries: env.contents.navigationHistory.getAllEntries().map((entry, id) => ({ id, url: entry.url, userTypedURL: entry.url, title: entry.title, transitionType: 'link' }))
      }),
      'Page.navigateToHistoryEntry': (params) => { env.contents.navigationHistory.goToIndex(Number(params.entryId)); return {} },
      'Page.addScriptToEvaluateOnNewDocument': (params) => {
        const identifier = String(++made)
        scripts.set(identifier, String(params.source))
        return { identifier }
      },
      'Page.removeScriptToEvaluateOnNewDocument': (params) => {
        if (!scripts.delete(String(params.identifier))) throw refuse('webContents.debugger.sendCommand', 'invalid-usage', `there is no script '${String(params.identifier)}'.`)
        return {}
      },
      'Browser.getVersion': () => {
        const agent = env.contents.getUserAgent()
        return { protocolVersion: '1.3', product: /(?:Headless)?Chrome\/[\d.]+/.exec(agent)?.[0] ?? 'Chrome', userAgent: agent, jsVersion: '', revision: '' }
      },
      'Network.setUserAgentOverride': userAgent,
      'Emulation.setUserAgentOverride': userAgent
    },
    newDocument: () => {
      const page = env.page() as { eval?: (code: string) => unknown } | undefined
      for (const source of scripts.values()) {
        try { page?.eval?.(source) } catch (error) { console.error(error) }
      }
    },
    reset: () => { scripts.clear() }
  }
}
