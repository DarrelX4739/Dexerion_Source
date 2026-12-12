#!/usr/bin/env python3
"""Only the opted-in private hosted Dexerion test bus may launch this service."""
import json
import os
import re
import sys

NAME = 'org.freedesktop.Notifications'
OBJECT = '/org/freedesktop/Notifications'
XML = '''<node><interface name="org.freedesktop.Notifications">
 <method name="GetCapabilities"><arg type="as" direction="out"/></method>
 <method name="GetServerInformation"><arg type="s" direction="out"/><arg type="s" direction="out"/>
   <arg type="s" direction="out"/><arg type="s" direction="out"/></method>
 <method name="Notify"><arg type="s" direction="in"/><arg type="u" direction="in"/>
   <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/>
   <arg type="as" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/>
   <arg type="u" direction="out"/></method>
 <method name="CloseNotification"><arg type="u" direction="in"/></method>
</interface></node>'''
TAGS = ('withheld', 'delayed', 'immediate', 'restart', 'refused')
INITIAL = ('withheld', 'delayed', 'immediate', 'refused')


def common_sender(senders):
    sources = [senders[tag][0] for tag in INITIAL if len(senders[tag]) == 1]
    return sources[0] if len(sources) == len(INITIAL) and len(set(sources)) == 1 else None


def tag_of(body, nonce):
    prefix = 'DexNotify_' + nonce + '_'
    suffix = body[len(prefix):] if body.startswith(prefix) else ''
    return suffix if suffix in TAGS else None


def main():
    from gi.repository import Gio, GLib
    spec = Gio.DBusNodeInfo.new_for_xml(XML)
    if sys.argv[1:] == ['--self-test']:
        assert sorted(method.name for method in spec.interfaces[0].methods) == [
            'CloseNotification', 'GetCapabilities', 'GetServerInformation', 'Notify']
        found = spec.interfaces[0].lookup_method('Notify')
        assert ''.join(arg.signature for arg in found.in_args) == 'susssasa{sv}i'
        assert ''.join(arg.signature for arg in found.out_args) == 'u'
        assert GLib.Variant('(u)', (42,)).unpack() == (42,)
        nonce = 'a123456789abcdef'
        assert [tag_of('DexNotify_' + nonce + '_' + k, nonce) for k in TAGS] == list(TAGS)
        assert tag_of('DexNotify_different_immediate', nonce) is None
        assert tag_of('DexNotify_' + nonce + '_immediate\n', nonce) is None
        stable = {tag: [':1.3'] for tag in INITIAL}
        assert common_sender(stable) == ':1.3'
        assert common_sender(dict(stable, immediate=[':1.12'])) is None
        assert common_sender(dict(stable, withheld=[])) is None
        assert common_sender(dict(stable, delayed=[':1.3', ':1.3'])) is None
        print('private service protocol self-test passed (no bus)')
        return 0
    if (len(sys.argv) != 3 or os.environ.get('DEX_E2E_PRIVATE_NOTIFICATIONS') != '1'
            or os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_OS') != 'Linux'
            or os.environ.get('GITHUB_REF') != 'refs/heads/review/dec07-native-qa'):
        raise SystemExit('Owned service only supports the explicit hosted review lane')
    nonce, socket = sys.argv[1:]
    import stat
    from urllib.parse import unquote
    addr = os.environ.get('DBUS_SESSION_BUS_ADDRESS', '')
    entries = addr[5:].split(',') if addr.startswith('unix:') and ';' not in addr else []
    path_value = [unquote(entry[5:]) for entry in entries if entry.startswith('path=')]
    if (not re.fullmatch('[a-f0-9]{16}', nonce) or path_value != [socket]
            or not re.fullmatch(r'/[A-Za-z0-9_./-]+/dex-task-bus\.[A-Za-z0-9]+/bus.sock', socket)):
        raise SystemExit('Not the exact isolated notification session socket')
    owned = os.lstat(socket)
    parent = os.lstat(os.path.dirname(socket))
    if (not stat.S_ISSOCK(owned.st_mode) or owned.st_uid != os.getuid()
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid() or parent.st_mode & 0o077):
        raise SystemExit('Notification session is not owned by the fixture')
    conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    loop = GLib.MainLoop()
    held = {}
    seen = {tag: 0 for tag in TAGS}
    senders = {tag: [] for tag in TAGS}
    retained_sender = None
    exit_code, owner, registration, next_id = 0, None, None, 2000
    permit_delayed = False

    def send(event, **extra):
        print(json.dumps({'kind': event, **extra}, separators=(',', ':')), flush=True)

    def finish(tag, ordinal, accepted):
        nonlocal next_id
        item = held.pop((tag, ordinal), None)
        if item is None:
            return False
        if accepted:
            next_id += 1
            item.return_value(GLib.Variant('(u)', (next_id,)))
            send('accepted', tag=tag, ordinal=ordinal, positiveId=True)
        else:
            item.return_dbus_error('org.freedesktop.Notifications.Error.FixtureRefused',
                                   'Synthetic hosted notification refusal')
            send('refused', tag=tag, ordinal=ordinal)
        return False

    def allow_delayed(ordinal):
        if (('delayed', ordinal) in held) and permit_delayed:
            return finish('delayed', ordinal, True)
        return True  # allow the independently attested peer save to finish first

    def method(_connection, _sender, _path, _iface, name, parameters, invocation):
        if name == 'GetCapabilities':
            return invocation.return_value(GLib.Variant('(as)', (['body'],)))
        if name == 'GetServerInformation':
            return invocation.return_value(GLib.Variant('(ssss)', ('Owned fixture', 'Dexerion QA', '1', '1.2')))
        if name == 'CloseNotification':
            return invocation.return_value(GLib.Variant('()', ()))
        if name != 'Notify':
            return invocation.return_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', 'Unexpected fixture method')
        _app, replaces, _icon, summary, body, _actions, _hints, _lifespan = parameters.unpack()
        tag = tag_of(body, nonce)
        if (tag is None or replaces != 0 or summary != 'Dexerion Tasks — due now'
                or not re.fullmatch(r':[0-9]+\.[0-9]+', _sender or '')):
            send('nonfixture')
            return invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', 'Only exact synthetic Tasks may be routed')
        seen[tag] += 1
        ordinal = seen[tag]
        if ordinal <= 2:
            senders[tag].append(_sender)
        send('requested', tag=tag, ordinal=ordinal)
        held[(tag, ordinal)] = invocation
        if tag in ('immediate', 'restart'):
            return finish(tag, ordinal, True)
        if tag == 'refused':
            return finish(tag, ordinal, False)
        GLib.timeout_add(35000, finish, tag, ordinal, False)
        if tag == 'delayed':
            GLib.timeout_add(8500, allow_delayed, ordinal)
        return None

    def acquired(_connection, _name):
        send('registered')

    def lost(_connection, _name):
        nonlocal exit_code
        send('registration-lost')
        exit_code = 1
        loop.quit()

    def name_still_owned(name, callback):
        # Query only the positive sender of these exact synthetic calls on
        # this test bus. Never expose its unique name to logs or artifacts.
        def ready(connection, result, _data):
            try:
                (value,) = connection.call_finish(result).unpack()
                callback(value if isinstance(value, bool) else None)
            except GLib.Error:
                callback(None)
        conn.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
                  GLib.Variant('(s)', (name,)), GLib.VariantType.new('(b)'), Gio.DBusCallFlags.NO_AUTO_START,
                  1500, None, ready, None)

    def receive(_fd, condition):
        nonlocal owner, registration, permit_delayed, exit_code, retained_sender
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            loop.quit()
            return False
        line = sys.stdin.readline(1024)
        try:
            command = json.loads(line)
            if command == {'op': 'register'} and registration is None:
                registration = conn.register_object(OBJECT, spec.interfaces[0], method, None, None)
                assert registration != 0
                owner = Gio.bus_own_name_on_connection(conn, NAME, Gio.BusNameOwnerFlags.NONE, acquired, lost)
            elif command == {'op': 'peer-durable'} and not permit_delayed:
                # A serial native broker can only progress after this reply.
                # The harness may not send this command until the peer save is
                # already durable while the original call is still in flight.
                if ('withheld', 1) not in held:
                    raise ValueError('the withheld transaction already settled')
                permit_delayed = True
                send('peer-durable-confirmed')
                finish('withheld', 1, False)
            elif command == {'op': 'prove-live-sender'} and retained_sender is None:
                retained_sender = common_sender(senders)
                if retained_sender is None:
                    send('live-sender-proof', initialSame=False, connected=False)
                else:
                    name_still_owned(retained_sender, lambda found:
                        send('live-sender-proof', initialSame=True, connected=found is True))
            elif command == {'op': 'prove-restart-sender'} and retained_sender is not None:
                candidates = senders['restart']
                if len(candidates) != 1 or candidates[0] == retained_sender:
                    send('restart-sender-proof', different=False, oldGone=False, connected=False)
                else:
                    name_still_owned(retained_sender, lambda old:
                        name_still_owned(candidates[0], lambda new:
                            send('restart-sender-proof', different=True, oldGone=old is False, connected=new is True)))
            elif command == {'op': 'stop'}:
                loop.quit()
                return False
            else:
                raise ValueError('unknown fixture command')
        except (ValueError, AssertionError, TypeError):
            send('invalid-command')
            exit_code = 1
            loop.quit()
            return False
        return True

    GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT,
                      GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, receive)
    send('listening-private-session')
    try:
        loop.run()
    finally:
        for tag, ordinal in list(held):
            finish(tag, ordinal, False)
        if owner is not None:
            Gio.bus_unown_name(owner)
        if registration is not None:
            conn.unregister_object(registration)
    return exit_code


if __name__ == '__main__':
    sys.exit(main())
