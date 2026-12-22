// The order and the separators `Menu.buildFromTemplate` gives a template, and what `setApplicationMenu`, `popup` and
// `insert` throw for. A test builds the same templates, so they are exported.
const item = (id, more = {}) => ({ id, label: id, ...more })
const rule = { type: 'separator' }
const templates = {
  before: [item('1'), item('2'), item('3', { before: ['1'] })],
  after: [item('1', { after: ['3'] }), item('2'), item('3')],
  groups: [item('1'), rule, item('2'), rule, item('3', { beforeGroupContaining: ['1'] }), item('4')],
  groupsAfter: [item('1', { afterGroupContaining: ['2'] }), rule, item('2'), rule, item('3')],
  merged: [item('1'), rule, item('2', { after: ['1'] }), rule, item('3')],
  cycle: [item('1', { before: ['2'] }), item('2', { before: ['1'] })],
  separators: [rule, item('a'), rule, rule, item('b'), rule],
  hidden: [item('a'), rule, item('h', { visible: false }), rule, item('b'), { type: 'separator', visible: false }],
  submenu: [item('s', { submenu: [rule, item('2'), item('1', { before: ['2'] }), rule] })]
}

module.exports = async ({ Menu, MenuItem }) => {
  const shape = (menu) => menu.items.map((each) => each.submenu ? [each.id, shape(each.submenu)] : each.type === 'separator' ? '-' : each.id)
  const thrown = (run) => { try { run(); return null } catch (error) { return error.constructor.name + ': ' + error.message } }
  const orders = {}
  for (const [name, template] of Object.entries(templates)) orders[name] = shape(Menu.buildFromTemplate(structuredClone(template)))
  const one = () => new MenuItem({ label: 'x' })
  return {
    orders,
    throws: {
      setApplicationMenu: thrown(() => Menu.setApplicationMenu(5)),
      popup: thrown(() => new Menu().popup(5)),
      insertPast: thrown(() => new Menu().insert(5, one())),
      insertBefore: thrown(() => new Menu().insert(-1, one())),
      noLabel: thrown(() => Menu.buildFromTemplate([{ type: 'checkbox' }]))
    }
  }
}
module.exports.templates = templates
