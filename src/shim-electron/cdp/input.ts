// `Input.*`: events the page is sent as a script sends them, so it reads `isTrusted` as `false` and the browser does
// nothing of its own with one. What a key would have typed is typed with the editing command.

import type { CdpEnv, Command, Params } from './types.js'

/** The protocol's bits for the held keys. */
const held = (modifiers: number): Record<string, boolean> => ({
  altKey: (modifiers & 1) !== 0,
  ctrlKey: (modifiers & 2) !== 0,
  metaKey: (modifiers & 4) !== 0,
  shiftKey: (modifiers & 8) !== 0
})

const KEY_TYPES: Readonly<Record<string, string>> = { keyDown: 'keydown', rawKeyDown: 'keydown', keyUp: 'keyup', char: 'keypress' }
const BUTTONS: Readonly<Record<string, number>> = { left: 0, middle: 1, right: 2, back: 3, forward: 4 }

export function inputCommands (env: CdpEnv): Record<string, Command> {
  const page = (): Record<string, any> | undefined => env.page() as Record<string, any> | undefined
  const type = (text: string): void => { page()?.document?.execCommand?.('insertText', false, text) }
  const focused = (): any => page()?.document?.activeElement ?? page()?.document?.body

  return {
    'Input.insertText': (params) => { type(String(params.text)); return {} },
    'Input.dispatchKeyEvent': (params: Params) => {
      const view = page()
      const name = KEY_TYPES[String(params.type)]
      if (view === undefined || name === undefined) return {}
      const event = new view.KeyboardEvent(name, {
        key: params.key ?? params.text ?? '', code: params.code ?? '', bubbles: true, cancelable: true, composed: true, repeat: params.autoRepeat === true, ...held(Number(params.modifiers ?? 0))
      })
      const went = focused()?.dispatchEvent(event) !== false
      if (went && (params.type === 'keyDown' || params.type === 'char') && typeof params.text === 'string' && params.text !== '' && params.text !== '\r') type(params.text)
      return {}
    },
    'Input.dispatchMouseEvent': (params: Params) => {
      const view = page()
      if (view === undefined) return {}
      const x = Number(params.x)
      const y = Number(params.y)
      const target = view.document?.elementFromPoint?.(x, y) ?? view.document?.body
      const button = BUTTONS[String(params.button)] ?? 0
      const init = { clientX: x, clientY: y, button, detail: Number(params.clickCount ?? 0), bubbles: true, cancelable: true, composed: true, ...held(Number(params.modifiers ?? 0)) }
      if (params.type === 'mouseWheel') {
        target?.dispatchEvent(new view.WheelEvent('wheel', { ...init, deltaX: Number(params.deltaX ?? 0), deltaY: Number(params.deltaY ?? 0) }))
        return {}
      }
      const names = params.type === 'mousePressed' ? ['mousedown'] : params.type === 'mouseReleased' ? ['mouseup'] : ['mousemove']
      if (params.type === 'mouseReleased' && Number(params.clickCount ?? 0) > 0) names.push(button === 2 ? 'contextmenu' : button === 0 ? 'click' : 'auxclick')
      if (params.type === 'mouseReleased' && Number(params.clickCount) === 2 && button === 0) names.push('dblclick')
      if (params.type === 'mousePressed') target?.focus?.()
      for (const name of names) target?.dispatchEvent(new view.MouseEvent(name, init))
      return {}
    }
  }
}
