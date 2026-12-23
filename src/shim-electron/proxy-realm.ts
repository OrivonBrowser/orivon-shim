// What a session's proxy takes from the realm: the Node layer it connects with, and the app's `'login'`.

import { event as electronEvent } from './download-item.js'
import type { Credentials, ProxyChallenge } from './proxy-connect.js'
import type { RouteLayer } from './proxy-route.js'

/** The realm's `net`, `tls`, `dns`, `http` and `https`, or `undefined` in a page that has no Node layer. */
export function proxyLayer (runtime: { require: (specifier: string) => unknown } | undefined): RouteLayer | undefined {
  if (runtime === undefined) return undefined
  try {
    return {
      net: runtime.require('net'), tls: runtime.require('tls'), dns: runtime.require('dns'), http: runtime.require('http'), https: runtime.require('https')
    } as RouteLayer
  } catch {
    return undefined
  }
}

/**
 * Asks the app's `'login'` for a proxy's name and password, with Electron's arguments. As in Electron, an app that
 * does not call `preventDefault` cancels.
 */
export async function appLogin (app: { emit: (name: string, ...args: unknown[]) => boolean }, challenge: ProxyChallenge, url: string, report: (error: unknown) => void): Promise<Credentials | undefined> {
  return await new Promise((resolve) => {
    const asked = electronEvent()
    const answer = (username?: string, password?: string): void => {
      resolve(asked.defaultPrevented && username !== undefined ? { username, password: password ?? '' } : undefined)
    }
    try {
      app.emit('login', asked, undefined, { url, pid: 0 }, challenge, answer)
    } catch (error) {
      report(error)
    }
    if (!asked.defaultPrevented) resolve(undefined)
  })
}
