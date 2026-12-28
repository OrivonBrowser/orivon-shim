// The job that may publish the package runs only tools this repository chose a version of.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const publish = workflow.slice(workflow.indexOf('\n  publish:'))

describe('the publish job', () => {
  it('installs no tool of a version it did not name', () => {
    expect(publish).not.toMatch(/npm\s+(?:install|i)\s+(?:--global|-g)\b/)
  })

  it('names the exact Node release it runs on', () => {
    expect(publish).toMatch(/node-version: '\d+\.\d+\.\d+'/)
  })
})
