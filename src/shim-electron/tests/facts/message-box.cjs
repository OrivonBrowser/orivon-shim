// What `dialog.showMessageBox` answers for a box whose `signal` had aborted before the call, which shows nothing: the
// button a cancel answers for several sets of buttons, the checkbox, and what a wrong option throws. And what
// `showCertificateTrustDialog` does where no system dialog trusts a certificate.
module.exports = async ({ dialog }) => {
  const signal = AbortSignal.abort()
  const cancel = async (options) => await dialog.showMessageBox({ message: 'm', signal, ...options })
  const answers = {
    none: await cancel({}),
    two: await cancel({ buttons: ['A', 'B'] }),
    twoDefaultFirst: await cancel({ buttons: ['A', 'B'], defaultId: 0 }),
    labelledCancel: await cancel({ buttons: ['Save', 'CANCEL', 'No'] }),
    labelledNo: await cancel({ buttons: ['Yes', 'no'] }),
    accessKeyCancel: await cancel({ buttons: ['Ok', '&Cancel'] }),
    normalizedCancel: await cancel({ buttons: ['Ok', '&Cancel'], normalizeAccessKeys: true }),
    given: await cancel({ buttons: ['A', 'B', 'C'], cancelId: 2 }),
    checkbox: await cancel({ checkboxLabel: 'c', checkboxChecked: true })
  }
  const thrown = async (call) => {
    try { await call(); return null } catch (error) { return `${error.name}: ${error.message}` }
  }
  return {
    answers,
    errors: {
      buttons: await thrown(() => cancel({ buttons: 'OK' })),
      title: await thrown(() => cancel({ title: 1 })),
      message: await thrown(() => cancel({ message: 1 })),
      detail: await thrown(() => cancel({ detail: 1 })),
      checkboxLabel: await thrown(() => cancel({ checkboxLabel: 1 })),
      checkedWithoutLabel: await thrown(() => cancel({ checkboxChecked: true }))
    },
    certificateTrust: await thrown(() => Promise.race([
      dialog.showCertificateTrustDialog({ certificate: {}, message: 'm' }),
      new Promise((resolve, reject) => { setTimeout(() => reject(new Error('never settled')), 2000) })
    ]))
  }
}
