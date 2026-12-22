# A notification service for the `notification` case: it takes the service's name on the session bus it is started on,
# and only where nobody holds it, so the case never reaches a desktop that would draw something. A notification whose
# title starts with `click`, `action` or `dismiss` is answered as a person would have.
import sys
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

NAME = 'org.freedesktop.Notifications'
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
if bus.request_name(NAME, dbus.bus.NAME_FLAG_DO_NOT_QUEUE) != dbus.bus.REQUEST_NAME_REPLY_PRIMARY_OWNER:
    sys.exit(3)


class Service(dbus.service.Object):
    last = 0

    def say(self, *words):
        print(*words, flush=True)

    @dbus.service.method(NAME, in_signature='susssasa{sv}i', out_signature='u')
    def Notify(self, app, replaces, icon, summary, body, actions, hints, timeout):
        self.last = replaces or self.last + 1
        number = self.last
        self.say('notify', summary, ','.join(str(a) for a in actions[0::2]))
        if summary.startswith('click'):
            GLib.timeout_add(100, lambda: self.ActionInvoked(number, 'default'))
        if summary.startswith('action') and len(actions) > 1:
            key = [str(a) for a in actions[0::2] if str(a) != 'default'][0]
            GLib.timeout_add(100, lambda: self.ActionInvoked(number, key))
        if summary.startswith('dismiss'):
            GLib.timeout_add(100, lambda: self.NotificationClosed(number, 2))
        return number

    @dbus.service.method(NAME, in_signature='u')
    def CloseNotification(self, number):
        self.say('close', int(number))
        self.NotificationClosed(number, 3)

    @dbus.service.method(NAME, out_signature='as')
    def GetCapabilities(self):
        return ['actions', 'body', 'body-markup', 'icon-static', 'persistence']

    @dbus.service.method(NAME, out_signature='ssss')
    def GetServerInformation(self):
        return ('facts', 'facts', '1', '1.2')

    @dbus.service.signal(NAME, signature='uu')
    def NotificationClosed(self, number, reason):
        pass

    @dbus.service.signal(NAME, signature='us')
    def ActionInvoked(self, number, key):
        pass


service = Service(bus, '/org/freedesktop/Notifications')
print('ready', flush=True)
GLib.MainLoop().run()
