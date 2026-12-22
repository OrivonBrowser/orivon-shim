// What a `Notification` of the main process does on Linux, with a notification service of the case's own
// (notification-service.py) on the session bus: run it on a private one, where no desktop's service holds the name.
const { spawn } = require('node:child_process')
const path = require('node:path')

module.exports = async ({ Notification }, { wait }) => {
  const service = spawn('python3', [path.join(__dirname, 'notification-service.py')], { stdio: ['ignore', 'pipe', 'inherit'] })
  const heard = []
  const ready = await new Promise((resolve) => {
    service.stdout.on('data', (data) => { for (const line of String(data).split('\n').filter(Boolean)) { heard.push(line); if (line === 'ready') resolve(true) } })
    service.on('exit', () => resolve(false))
    service.on('error', () => resolve(false))
  })
  if (!ready) return { skipped: 'the notification name was taken, or python3 has no dbus' }
  const EVENTS = ['show', 'click', 'close', 'reply', 'action', 'failed']
  const run = async (options, then) => {
    const events = []
    const note = new Notification(options)
    for (const name of EVENTS) note.on(name, (event, ...rest) => { events.push({ name, args: rest, keys: Object.keys(event ?? {}).filter((k) => k !== 'preventDefault' && k !== 'sender' && k !== 'defaultPrevented').sort() }) })
    await then(note, events)
    await wait(700)
    return events
  }
  const defaults = new Notification()
  const given = new Notification({ title: 't', body: 'b', silent: true, hasReply: true, timeoutType: 'never', urgency: 'critical', actions: [{ type: 'button', text: 'A' }], replyPlaceholder: 'r', closeButtonText: 'c', subtitle: 's' })
  const read = (n) => Object.fromEntries(['title', 'subtitle', 'body', 'silent', 'hasReply', 'timeoutType', 'urgency', 'actions', 'replyPlaceholder', 'closeButtonText', 'sound', 'toastXml', 'groupId', 'groupTitle'].map((k) => [k, n[k] === undefined ? '(undefined)' : n[k]]))
  const value = {
    supported: Notification.isSupported(),
    defaults: read(defaults),
    given: read(given),
    idType: typeof defaults.id,
    idLength: String(defaults.id).length,
    static: Object.fromEntries(['getHistory', 'handleActivation', 'remove', 'removeAll', 'removeGroup'].map((k) => [k, typeof Notification[k]])),
    badOptions: (() => { try { new Notification({ title: 5, silent: 'yes' }); return 'ok' } catch (error) { return `${error.name}: ${error.message}` } })(),
    show: await run({ title: 'plain', body: 'b', silent: true }, (n) => n.show()),
    showTwice: await run({ title: 'twice', silent: true }, async (n) => { n.show(); await wait(200); n.show() }),
    closeShown: await run({ title: 'closing', silent: true }, async (n) => { n.show(); await wait(200); n.close() }),
    closeUnshown: await run({ title: 'unshown', silent: true }, (n) => n.close()),
    closeTwice: await run({ title: 'again', silent: true }, async (n) => { n.show(); await wait(200); n.close(); n.close() }),
    click: await run({ title: 'click', silent: true }, (n) => n.show()),
    dismiss: await run({ title: 'dismiss', silent: true }, (n) => n.show()),
    action: await run({ title: 'action', silent: true, actions: [{ type: 'button', text: 'Yes' }, { type: 'button', text: 'No' }] }, (n) => n.show())
  }
  value.sent = heard.filter((line) => line !== 'ready')
  service.kill()
  return value
}
