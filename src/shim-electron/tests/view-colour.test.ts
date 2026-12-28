import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { placeFrame, type FramePlace } from '../view-frame.js'
import { paintFrame } from '../frame-box.js'

const PLACE: FramePlace = { x: 1, y: 2, width: 30, height: 40, shown: true, order: 0, background: undefined, radius: 0 }

const element = (): HTMLElement => new Window().document.createElement('iframe') as unknown as HTMLElement

describe('the background colour of a view or a window', () => {
  it('is set', () => {
    const made = element()
    placeFrame(made, { ...PLACE, background: '#102030' })
    expect([made.style.getPropertyValue('background-color'), made.style.getPropertyPriority('background-color')]).toEqual(['#102030', 'important'])
  })

  it('declares nothing but itself, whatever text it is given', () => {
    const placed = element()
    placeFrame(placed, { ...PLACE, background: 'red; top: 0px !important' })
    const painted = element()
    paintFrame(painted, 'red; position: static !important')
    expect([placed.style.getPropertyValue('top'), painted.style.getPropertyValue('position')]).toEqual(['2px', 'fixed'])
  })
})
