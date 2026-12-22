// A stand-in for the page that a run listens to: the two functions the runner uses, a record of what is listening, and a way to
// send an event the way the browser does.

import { type PageEventTarget } from '../../options.js'

export interface FakePage extends PageEventTarget {
  /** Listeners now registered, as `type` names. */
  listening: () => string[]
  dispatch: (type: 'error' | 'unhandledrejection', props: object) => Event
}

export function fakePage (): FakePage {
  const target = new EventTarget()
  const listening: string[] = []
  return {
    addEventListener: (type, listener) => { listening.push(type); target.addEventListener(type, listener) },
    removeEventListener: (type, listener) => {
      const at = listening.indexOf(type)
      if (at !== -1) listening.splice(at, 1)
      target.removeEventListener(type, listener)
    },
    listening: () => [...listening],
    dispatch: (type, props) => {
      const event = Object.assign(new Event(type, { cancelable: true }), props)
      target.dispatchEvent(event)
      return event
    }
  }
}
