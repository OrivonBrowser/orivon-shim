// The `junit` reporter (Node's `internal/test_runner/reporter/junit`): the run as a JUnit XML document, written when
// the run ends.

import { hostname } from 'os'
import { pinName } from '../utils.js'
import { inspectWithNoCustomRetry } from './utils.js'

const inspectOptions = { colors: false, breakLength: Infinity }

interface TreeNode {
  tag?: string
  attrs: Record<string, unknown>
  nesting: number
  parent?: TreeNode | null
  children?: Array<TreeNode | string>
  comment?: string
  failures?: number
}

function escapeAttribute (s = ''): string {
  return escapeContent(s.replace(/\n/g, '').replace(/"/g, '&quot;'))
}

function escapeContent (s = ''): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

function escapeComment (s = ''): string {
  return s.replace(/--/g, '&#45;&#45;')
}

function treeToXML (tree: TreeNode | string): string {
  if (typeof tree === 'string') {
    return `${escapeContent(tree)}\n`
  }
  const { tag, attrs, nesting, children, comment } = tree
  const indent = '\t'.repeat(nesting + 1)
  if (comment) {
    return `${indent}<!-- ${escapeComment(comment)} -->\n`
  }
  const attrsString = Object.entries(attrs)
    .map(([key, value]) => `${key}="${escapeAttribute(String(value))}"`)
    .join(' ')
  if (!children?.length) {
    return `${indent}<${String(tag)} ${attrsString}/>\n`
  }
  const childrenString = (children ?? []).map(treeToXML).join('')
  return `${indent}<${String(tag)} ${attrsString}>\n${childrenString}${indent}</${String(tag)}>\n`
}

function isFailure (node: TreeNode | string): boolean {
  return typeof node !== 'string' && Boolean((node.children?.some((c) => typeof c !== 'string' && c.tag === 'failure')) || node.attrs.failures)
}

function isSkipped (node: TreeNode | string): boolean {
  return typeof node !== 'string' && Boolean((node.children?.some((c) => typeof c !== 'string' && c.tag === 'skipped')) || node.attrs.skipped)
}

interface JunitEvent {
  type: string
  data: {
    name: string
    nesting: number
    classname?: string
    file?: string
    skip?: string | true
    todo?: string | true
    message?: string
    details?: { duration_ms: number, error?: { failureType?: string, code?: string, message?: string } }
  }
}

export default async function * junitReporter (source: AsyncIterable<JunitEvent>): AsyncGenerator<string> {
  yield '<?xml version="1.0" encoding="utf-8"?>\n'
  yield '<testsuites>\n'
  let currentSuite: TreeNode | null = null
  const roots: TreeNode[] = []
  const HOSTNAME = hostname()

  function startTest (event: { data: { name: string, nesting: number } }): void {
    const originalSuite: TreeNode | null = currentSuite
    currentSuite = {
      attrs: { name: event.data.name },
      nesting: event.data.nesting,
      parent: currentSuite,
      children: []
    }
    if (originalSuite?.children) {
      originalSuite.children.push(currentSuite)
    }
    if (!currentSuite.parent) {
      roots.push(currentSuite)
    }
  }

  for await (const event of source) {
    switch (event.type) {
      case 'test:start': {
        startTest(event)
        break
      }
      case 'test:pass':
      case 'test:fail': {
        if (!currentSuite) {
          startTest({ data: { name: 'root', nesting: 0 } })
        }
        let suite = currentSuite as TreeNode
        if (suite.attrs.name !== event.data.name || suite.nesting !== event.data.nesting) {
          startTest(event)
          suite = currentSuite as unknown as TreeNode
        }
        const currentTest: TreeNode = suite
        if (suite.nesting === event.data.nesting) {
          currentSuite = suite.parent ?? null
        }
        currentTest.attrs.time = ((event.data.details as { duration_ms: number }).duration_ms / 1000).toFixed(6)
        const children = currentTest.children as Array<TreeNode | string>
        const nonCommentChildren = children.filter((c) => typeof c === 'string' || c.comment == null)
        if (nonCommentChildren.length > 0) {
          currentTest.tag = 'testsuite'
          currentTest.attrs.disabled = 0
          currentTest.attrs.errors = 0
          currentTest.attrs.tests = nonCommentChildren.length
          currentTest.attrs.failures = children.filter(isFailure).length
          currentTest.attrs.skipped = children.filter(isSkipped).length
          currentTest.attrs.hostname = HOSTNAME
        } else {
          currentTest.tag = 'testcase'
          currentTest.attrs.classname = event.data.classname ?? 'test'
          if (event.data.file) {
            currentTest.attrs.file = event.data.file
          }
          if (event.data.skip) {
            children.push({ nesting: event.data.nesting + 1, tag: 'skipped', attrs: { type: 'skipped', message: event.data.skip } })
          }
          if (event.data.todo) {
            children.push({ nesting: event.data.nesting + 1, tag: 'skipped', attrs: { type: 'todo', message: event.data.todo } })
          }
          if (event.type === 'test:fail') {
            const error = event.data.details?.error
            children.push({
              nesting: event.data.nesting + 1,
              tag: 'failure',
              attrs: { type: error?.failureType || error?.code, message: error?.message ?? '' },
              children: [inspectWithNoCustomRetry(error, inspectOptions)]
            })
            currentTest.failures = 1
            currentTest.attrs.failure = error?.message ?? ''
          }
        }
        break
      }
      case 'test:diagnostic': {
        const parent = (currentSuite as TreeNode | null)?.children ?? roots
        parent.push({ nesting: event.data.nesting, comment: event.data.message as string, attrs: {} })
        break
      } default:
        break
    }
  }
  for (const suite of roots) {
    yield treeToXML(suite)
  }
  yield '</testsuites>\n'
}
pinName(junitReporter, 'junitReporter')
