"""Drive only the dedicated 1280x900 Xvfb supplied by run.sh."""
import os, struct, time, zlib
from Xlib import X, XK, Xatom, display, error, protocol
from Xlib.ext import xtest

def wait_for(fn, what, seconds=60):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        result = fn()
        if result:
            return result
        time.sleep(.2)
    raise RuntimeError('timeout: ' + what)

def chunk(kind, data):
    return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))

class Screen:
    def __init__(self):
        self.d = display.Display()
        self.root = self.d.screen().root
        g = self.root.get_geometry()
        if (g.width,g.height,g.depth) != (1280,900,24) or not self.d.has_extension('XTEST'):
            raise RuntimeError('private Xvfb required')

    def find(self, title):
        for w in self.root.query_tree().children:
            try:
                if w.get_attributes().map_state != X.IsViewable:
                    continue
                data = w.get_full_property(self.d.intern_atom('_NET_WM_NAME'),X.AnyPropertyType)
                actual = bytes(data.value).decode('utf-8') if data else w.get_wm_name()
                if actual == title:
                    return w
            except (error.BadWindow,UnicodeError):
                continue

    def pid(self, w):
        return int(w.get_full_property(self.d.intern_atom('_NET_WM_PID'),Xatom.CARDINAL).value[0])

    def enter(self, w):
        w.configure(stack_mode=X.Above)
        w.set_input_focus(X.RevertToParent,X.CurrentTime)
        self.d.sync()
        if self.d.get_input_focus().focus.id != w.id:
            raise RuntimeError('Setup lost focus')
        code = self.d.keysym_to_keycode(XK.string_to_keysym('Return'))
        for key in [X.KeyPress,X.KeyRelease]:
            xtest.fake_input(self.d,key,code)
        self.d.sync()

    def close(self, w):
        atom = self.d.intern_atom('WM_DELETE_WINDOW')
        if atom not in w.get_wm_protocols():
            raise RuntimeError('no normal close protocol')
        w.send_event(protocol.event.ClientMessage(window=w,client_type=self.d.intern_atom('WM_PROTOCOLS'),
                     data=(32,[atom,X.CurrentTime,0,0,0])))
        self.d.sync()

    def shot(self, path):
        # Dedicated display only. Include native child views instead of just the shell.
        d = self.root.get_image(0,0,1280,900,X.ZPixmap,0xffffffff).data
        if len(d) != 1280*900*4:
            raise RuntimeError('unexpected visual')
        rgb = bytearray(1280*900*3)
        for i in range(3):
            rgb[i::3] = d[2-i::4]
        if len(set(rgb)) < 8:
            raise RuntimeError('blank display')
        rows = b''.join(b'\0'+rgb[i:i+3840] for i in range(0,len(rgb),3840))
        png = b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',1280,900,8,2,0,0,0))
        path.write_bytes(png+chunk(b'IDAT',zlib.compress(rows))+chunk(b'IEND',b''))
