"""Five-page, script-free native-reading fixture; no browser or metric collector."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from secrets import token_hex
from threading import Lock, Thread
import json
import re

VIEW=(890,615)
PHYSICAL_DPI=96
FOREGROUND=4
ROLES=("dexerion","edge","chrome")
REVIEW_COHORT="candidate-beta-edge"
REVIEW_ROLES=("candidate","beta","edge")
STRIDE=540
N=13
EDGE=8
INSET=12
CORNER=("d91751","37d89a","f1b638","5669ed")
MARGIN="f4f2e9"
PANEL="ffffff"
SYNC="a1269d"
ZERO="183a55"
ONE="2fad7b"
X=688
MARK_TOP=40
MARK_H=10
CELL=8
CODE=18  # start, payload, sum, stop
VERSION=2
STEP_TIMES_MS=tuple(4000*i for i in range(1,13))
PROBE_OFFSET_MS=750
PROBE_SLOP_MS=75
INPUT_SLOP_MS=50
# Driver outside this fixture can use only these specific owned native keys.
ACTIONS=tuple((ms,0x22 if i<8 else 0x21,ms+PROBE_OFFSET_MS) for i,ms in enumerate(STEP_TIMES_MS))
PATH_PATTERN=re.compile(r"/owned-reading/([a-f0-9]{32})/0([0-4])\Z")
CSP=("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; "
     "script-src 'none'; style-src 'unsafe-inline'")
SHA_RE=re.compile(r"[0-9a-f]{64}\Z")
RASTER_POLICY="owned-reading-exact-rgb-text-v1"
TEXT_RECT=(82,0,582,615)  # page relative, excludes fiducials/chrome/scroll rail
PRIMARY_INK=bytes.fromhex("203229")
EYEBROW_INK=bytes.fromhex("43695b")
EVEN_PANEL=bytes.fromhex("f9f8f3")
BASE_PANEL=bytes.fromhex(MARGIN)
BODIES_SHA=(
    "387e5787dff9e441aceb5fac0a576fbe471040c77c268637796fe325ae0a820c",
    "d41e7d9b94ee1d9305d5f4c1326d2ace2c482c4fa3b153b270a998f17322d6ae",
    "62fc2141d362d31baebfabdb89ccae2aaeb60c38321fb4f9fa0f1af2232f5023",
    "936889e3068ff6f25b736f7a8540b732d4095d8a29662fcb7d27c734f6f05550",
    "c0d5bdb9706d8356ce0abe129ac2c4cdb9191fce80190edd7d018f753e8d786c",
)

NOTES=(
    ("Before the gate","The western harbour has a short public path above the old landing. On calm mornings the ferry wake reaches the stones in separate lines.",
     "A brass plaque on the gate carries the date of the repair. Beneath it the lower rail has a pale patch where the paint has worn away.",
     "The path is just wide enough for two people to pass. Stop at the first low wall for a clear view into the shallow water."),
    ("The first low wall","At the bottom of the wall, flat oyster shells catch the light. Some are white inside and dark on the outside.",
     "A higher band of the stone stays dry, even when the tide is full. It holds a narrow strip of grass and two small white flowers.",
     "Look back toward the gate before continuing. From this angle the posts line up with the far steps and the older stone wall is easier to see."),
    ("Work on the jetty","The jetty was built in sections. The joint between the first two rows of boards is still visible where the grain changes.",
     "Small holes beside a newer bolt show where a rail once stood. The two boards closest to shore have been turned over rather than replaced.",
     "At the end of the barrier, the water moves in little circles before it joins the open harbour. Some carry a leaf for several metres."),
    ("Paperbarks above the bend","Peeling bark curls away from the trunks just above the path. Its pale surface is dry on top and a little darker under the loose edge.",
     "Young leaves catch direct sun while the plants below remain in shade. There is a clear line between the two on the ground.",
     "At the bend watch for a gap between the trees. In winter it frames a small square of water that disappears as the leaves thicken."),
    ("The boat shed","Morning light catches the grooves in the corrugated roof. Thin patches of rust follow lines left by water.",
     "The doors were once painted two shades of blue. Near the hinges the older darker paint is still visible beneath a layer of grey.",
     "A white buoy hangs from the western post. When the breeze rises it taps the post at irregular intervals."),
    ("A ledge of sandstone","The path narrows beside pale sandstone where the hillside was cut back. A fine line of darker grit runs straight through the face.",
     "A crack just below the seat carries water from the soil above. The stone stays cool there well after the sun has reached it.",
     "Two round depressions on the flat ledge hold rain. Leaves that fall in them cast shadows across the shallow surface."),
    ("Where reeds turn","Tall reeds stand where the bank slopes slowly into the water. Their seed heads lean over bare mud at low tide.",
     "The wind follows a different course between the reeds and the open track. A gust can move through one patch without touching the next.",
     "The smallest tracks in the mud are almost invisible from above. From the side, tiny ridges beside each footprint make them easier to find."),
    ("A borrowed bench","A simple wooden bench faces away from the wind. The centre of the seat is worn smoother than either end.",
     "The board below is newer and held by two ordinary bolts. An older screw hole just to the left has been filled with a thin piece of timber.",
     "Pause here and compare the two far points of land. One appears higher at low tide because the exposed rock extends toward the water."),
    ("The short steps","Six worn steps descend toward a landing where the stones change colour. After rain their edges are still wet long after the path dries.",
     "On the third step a fine groove follows the side wall. It carries small fragments of leaf to the lower corner.",
     "Above the steps, a square iron plate sits in the stone. Its four holes show where the old handrail once stood."),
    ("A channel in the sand","At low water a shallow channel runs around a bank of sand. Its edge is sharp on the inside of the curve and diffuse on the outside.",
     "A darker strand of weed traces the last high water line. Beneath it there are small clear pieces of shell and two smooth pebbles.",
     "It is worth looking twice before the tide changes. The clearest marks are gone before the higher stones become wet."),
    ("Beyond the last post","The view opens after the last timber post. There is no wall here, just a short drop to a sloping strip of gravel.",
     "On a still day the opposite bank is reflected in the water. Ripples near this side stretch the image into broken vertical bands.",
     "The early ferry rounds the point before it comes into view. A soft wake arrives first, then the sound of its engines."),
    ("The track back","The return track crosses higher ground beneath two large trees. Dry leaves collect where the slope levels out.",
     "Looking from here, the landing is smaller than it seemed below. The new boards are brighter but the old posts still set the shape.",
     "As the path bends inland, the sheds on the opposite bank gradually disappear. Keep to the sealed track toward the gate."),
    ("The gate again","On the way out the last piece of railing catches the sun at an angle. The clear varnish on the top is much thicker near the corner.",
     "A faint old line in the wall marks the level of the repaired path. It is easier to see now that the lower stones have dried.",
     "Close the gate gently behind you. Beyond it the water can be heard for a few steps before the street takes over."),
)
SIDE=("An outline of the shoreline","The stone and timber record","Notes for the return track","A quiet landing from above")


class Hold(ValueError): pass


def need(ok,reason="article_fixture_unverified"):
    if not ok: raise Hold(reason)


def whole(v,minval,maxval):
    return type(v) is int and minval<=v<=maxval


def checksum(page,section):
    value=(VERSION<<7)|(page<<4)|section
    acc=0b10101
    for v in range(9,-1,-1):
        incoming=((value>>v)&1)^((acc>>4)&1)
        acc=((acc<<1)&31)^(0b00101 if incoming else 0)
    return acc


def code(page,section):
    need(whole(page,0,FOREGROUND) and whole(section,0,N-1) and (page==FOREGROUND or section==0))
    return (1,0,1)+tuple((v>>i)&1 for v,n in ((VERSION,2),(page,3),(section,4),(checksum(page,section),5))
                              for i in range(n-1,-1,-1))+(1,)


def read_code(top,bottom):
    need(type(top) is tuple and type(bottom) is tuple and len(top)==len(bottom)==CODE and
         top[:3]==(1,0,1) and top[-1]==1 and all(whole(a,0,1) and whole(b,0,1) and a==1-b for a,b in zip(top,bottom)))
    decode=lambda r: int("".join(map(str,r)),2)
    need(decode(top[3:5])==VERSION)
    page,section=decode(top[5:8]),decode(top[8:12])
    need(top==code(page,section),"article_optical_code_checksum_mismatch")
    return page,section


def _fiducial(page,section):
    streams=(code(page,section),tuple(1-b for b in code(page,section)))
    bars="".join('<span>'+''.join(f'<i style="background:#{ONE if b else ZERO}"></i>' for b in bits)+'</span>'
                 for bits in streams)
    return '<div class="mark" aria-hidden="true"><b></b>'+bars+'</div>'


STYLE=f"""html,body{{margin:0;color-scheme:light;color:#203229;background:#{MARGIN};font:18px/1.52 system-ui,sans-serif}}
/* Hide only this fixture's scrollbar so CSS and physical crop agree. No snap or smooth override. */
html{{scrollbar-width:none}}html::-webkit-scrollbar{{display:none}}
main{{margin:0;padding:0;width:100%}}
section{{position:relative;height:{STRIDE}px;box-sizing:border-box;padding:35px 96px;overflow:hidden}}
section:nth-child(even){{background:#f9f8f3}}
article section p,.card p{{width:535px;margin:0 0 12px}}
article h1,article h2,.card h1{{margin:2px 0 18px;width:535px;font:700 29px/1.12 system-ui,sans-serif}}
.eyebrow{{font:700 14px/1.6 system-ui,sans-serif;letter-spacing:.12em;color:#43695b}}
.corner{{z-index:3;width:8px;height:8px;position:fixed;pointer-events:none}}
.corner.a{{left:12px;top:12px;background:#{CORNER[0]}}}.corner.b{{right:12px;top:12px;background:#{CORNER[1]}}}
.corner.c{{left:12px;bottom:12px;background:#{CORNER[2]}}}.corner.d{{right:12px;bottom:12px;background:#{CORNER[3]}}}
.edge{{z-index:3;width:8px;height:8px;position:fixed;top:24px;left:24px;background:#{PANEL};pointer-events:none}}
.mark{{position:absolute;top:{MARK_TOP}px;left:{X}px;width:{CODE*CELL}px;height:{MARK_H*3}px;overflow:hidden}}
.mark b,.mark span{{display:flex;height:{MARK_H}px;width:{CODE*CELL}px}}
.mark b{{background:#{SYNC}}}.mark i{{display:block;height:{MARK_H}px;width:{CELL}px}}
.card{{position:relative;box-sizing:border-box;height:{VIEW[1]}px;padding:35px 96px;background:#{MARGIN}}}"""


def body(slot):
    need(whole(slot,0,FOREGROUND))
    title=SIDE[slot] if slot<FOREGROUND else "Field notes along the harbour"
    pieces=['<!doctype html><html lang="en"><meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width,initial-scale=1">',
            '<meta name="referrer" content="no-referrer"><title>',escape(title),'</title>',
            '<style>',STYLE,'</style><body><div aria-hidden="true" class="corner a"></div>',
            '<div aria-hidden="true" class="corner b"></div><div aria-hidden="true" class="corner c"></div>',
            '<div aria-hidden="true" class="corner d"></div><div aria-hidden="true" class="edge"></div><main>']
    if slot<FOREGROUND:
        pieces+=['<div class="card"><p class="eyebrow">HARBOUR NOTE ',str(slot+1),'</p><h1>',escape(title),'</h1>',
                 '<p>This continuation stays open while the main article is read.</p>',
                 '<p>Compare the shape of the lower landing at the next visit.</p>',_fiducial(slot,0),'</div>']
    else:
        pieces.append('<article aria-label="Field notes along the harbour">')
        for i,part in enumerate(NOTES):
            heading="h1" if i==0 else "h2"
            pieces+=['<section><p class="eyebrow">FIELD NOTE ',f'{i+1:02d}','</p>',f'<{heading}>',escape(part[0]),
                     f'</{heading}>',*(f'<p>{escape(x)}</p>' for x in part[1:]),_fiducial(slot,i),'</section>']
        pieces.append('</article>')
    return (''.join(pieces)+'</main></body></html>\n').encode("ascii")


def pinned_bodies():
    rows=tuple(body(slot) for slot in range(FOREGROUND+1))
    need(tuple(sha256(p).hexdigest() for p in rows)==BODIES_SHA,"article_scene_pin_changed")
    return rows


class Delivery:
    """HTTP loads, not object identity, retention process or measurement evidence."""
    __slots__=("_guard","_next","_phase","_bad")

    def __init__(self):
        self._guard=Lock()
        self._next=0
        self._phase="setup"
        self._bad=False

    def take(self,slot,write):
        with self._guard:
            if (self._bad or self._phase!="setup" or
                    not whole(slot,0,FOREGROUND) or slot!=self._next):
                self._bad=True
                return False
            try:
                self._bad=write() is not True
            except (OSError,ValueError):
                self._bad=True
                raise
            if self._bad:
                raise Hold("article_http_body_incomplete")
            self._next+=1
            return True

    def advance(self,phase):
        order={"setup":"timed","timed":"verify","verify":"done"}
        with self._guard:
            need(not self._bad and self._next==FOREGROUND+1 and order.get(self._phase)==phase
                 and phase in ("timed","verify","done"),"article_http_order_or_revisit_changed")
            self._phase=phase

    def finish(self):
        with self._guard:
            need(self._phase=="done" and not self._bad,"article_http_order_or_revisit_changed")
            return {"fixtureDeliveries":self._next,"sameDocumentInstanceVerified":False,
                    "continuousBackgroundLivenessVerified":False}


def request_slot(path,hosts,host,nonce):
    if hosts!=[host]: return 421,None
    m=PATH_PATTERN.fullmatch(path) if type(path) is str and len(path)<=64 else None
    if m is None or m[1]!=nonce: return 404,None
    return 200,int(m[2])


@contextmanager
def serve_pinned():
    """Loopback-only owned fixture. No installation, external requests or input injection."""
    rows=pinned_bodies()
    nonce=token_hex(16)
    ledger=Delivery()

    class Server(ThreadingHTTPServer):
        # The outer job owns the hard limit. Join all owned fixture handlers
        # on close before the driver accepts final delivery.
        daemon_threads=False
        block_on_close=True
        def handle_error(self,*args):
            pass

    class Handler(BaseHTTPRequestHandler):
        timeout=2
        def log_message(self,*args):
            pass
        def reply(self,status,payload=b""):
            self.send_response(status)
            self.send_header("Cache-Control","no-store")
            self.send_header("Connection","close")
            self.send_header("Content-Length",str(len(payload)))
            self.send_header("Referrer-Policy","no-referrer")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Content-Security-Policy",CSP)
            if payload:
                self.send_header("Content-Type","text/html; charset=ascii")
            self.end_headers()
            self.close_connection=True
            return self.wfile.write(payload)==len(payload) if payload else True
        def do_GET(self):
            status,slot=request_slot(self.path,self.headers.get_all("Host"),host,nonce)
            if status!=200:
                self.reply(status)
            elif not ledger.take(slot,lambda:self.reply(200,rows[slot])):
                self.reply(409)
        def do_POST(self): self.reply(405)
        def do_HEAD(self): self.reply(405)

    with Server(("127.0.0.1",0),Handler) as server:
        host=f"127.0.0.1:{server.server_port}"
        thread=Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield ledger,tuple(f"http://{host}/owned-reading/{nonce}/{i:02d}" for i in range(FOREGROUND+1))
        finally:
            server.shutdown()
            thread.join()


@dataclass(frozen=True,slots=True)
class Seen:
    slot:int
    offset:int
    section_at_top:int
    page_origin:tuple[int,int]
    content_sha256:str


def _layout(raw):
    need(type(raw) is bytes and len(raw)<=4096*2160*3+40,"article_native_ppm_unverified")
    m=re.match(rb"P6\n([1-9][0-9]{2,3}) ([1-9][0-9]{2,3})\n255\n",raw)
    need(m is not None,"article_native_ppm_unverified")
    w,h=map(int,m.groups())
    need(VIEW[0]<=w<=4096 and VIEW[1]<=h<=2160 and len(raw)==m.end()+w*h*3,"article_native_ppm_unverified")
    return w,h,m.end()


def _corners(raw,layout,clr):
    w,h,base=layout
    color=bytes.fromhex(clr)
    pat=color*EDGE
    pos=raw.find(pat,base)
    seen=set()
    examined=0
    while pos!=-1:
        examined+=1
        need(examined<=160,"article_optical_viewport_ambiguous")
        off=pos-base
        y,x=divmod(off//3,w)
        if off%3==0 and x<=w-EDGE and y<=h-EDGE and (
                x==0 or raw[pos-3:pos]!=color) and (
                y==0 or raw[pos-w*3:pos-w*3+3]!=color) and all(
                raw[pos+delta*w*3:pos+delta*w*3+len(pat)]==pat for delta in range(EDGE)):
            seen.add((x,y))
        pos=raw.find(pat,pos+1)
    return seen


def _content(raw,layout,origin,page,offset):
    """Full exact RGB ROI, with simple independent blank/mask/structure vetoes.

    No sparse glyph identity claim; exact equality to a separately reviewed
    native reference is still required at the specific page and offset.
    """
    w,_,base=layout
    ox,oy=origin
    rx,ry,rw,rh=TEXT_RECT
    digest=sha256()
    bands=0
    active=False
    ink=0
    for y in range(ry,ry+rh):
        p=base+((oy+y)*w+ox+rx)*3
        row=raw[p:p+3*rw]
        logical_y=y+offset
        fill=(EVEN_PANEL if page==FOREGROUND and logical_y//STRIDE%2 else BASE_PANEL)
        # CSS leaves both margins and the lower portion of each section empty.
        need(row[:10*3]==fill*10 and row[-14*3:]==fill*14,"article_text_crop_obstructed")
        if logical_y%STRIDE<30 or logical_y%STRIDE>=355:
            need(row==fill*rw,"article_text_crop_obstructed")
        # Require repeated dark on-palette ink bands. The bounds reject empty,
        # solid synthetic boxes and screenshot marker-only inputs independently
        # of the separately pinned exact digest check below.
        row_ink=row.count(PRIMARY_INK)+row.count(EYEBROW_INK)
        need(row_ink<=330,"article_text_crop_obstructed")
        ink+=row_ink
        visible=row_ink>=4
        if visible and not active:
            bands+=1
        active=visible
        digest.update(row)
    need(ink>=240 and bands>=4,"article_text_crop_empty_or_incomplete")
    return digest.hexdigest()


def from_native_ppm(raw):
    """Extract fixture slot and in-document pixel offset from rendered blocks.

    Caller separately verifies an owned exact foreground DWM/graphics capture
    and 96 DPI. A PPM is not itself proof of native acquisition.
    """
    w,h,base=layout=_layout(raw)
    tw,th=VIEW
    a,b,c,d=(_corners(raw,layout,x) for x in CORNER)
    dx,dy=tw-2*INSET-EDGE,th-2*INSET-EDGE
    origins=[(x-INSET,y-INSET) for x,y in a if (x+dx,y) in b and (x,y+dy) in c and (x+dx,y+dy) in d]
    need(len(origins)==1,"article_optical_viewport_not_unique")
    ox,oy=origins[0]
    need(0<=ox<=w-tw and 0<=oy<=h-th,"article_optical_viewport_cropped")
    def pix(x,y):
        p=base+((oy+y)*w+ox+x)*3
        return raw[p:p+3]
    def strip(x,y,n):
        p=base+((oy+y)*w+ox+x)*3
        return raw[p:p+3*n]
    need(pix(27,27)==bytes.fromhex(PANEL),"article_optical_viewport_occluded")
    sync,off,on=map(bytes.fromhex,(SYNC,ZERO,ONE))
    starts=[y for y in range(th-3*MARK_H+1) if pix(X,y)==sync and
            (y==0 or pix(X,y-1)!=sync)]
    need(1<=len(starts)<=2,"article_optical_marker_missing_or_ambiguous")
    answers=[]
    for y in starts:
        # Ignore a marker whose sync band is visibly clipped by the top crop.
        if y==0 and pix(X,MARK_H-1)!=sync:
            continue
        need(all(strip(X,y+ys,CODE*CELL)==sync*(CODE*CELL) for ys in range(MARK_H)),
             "article_optical_sync_unverified")
        values=[]
        for y0 in (y+MARK_H,y+2*MARK_H):
            row=[]
            for i in range(CODE):
                sample=pix(X+i*CELL+CELL//2,y0+MARK_H//2)
                need(sample in (off,on),"article_optical_marker_contaminated")
                row.append(int(sample==on))
            expected=b"".join((on if val else off)*CELL for val in row)
            need(all(strip(X,y0+ys,CODE*CELL)==expected for ys in range(MARK_H)),
                 "article_optical_tiles_not_exact")
            values.append(tuple(row))
        page,section=read_code(*values)
        offset=section*STRIDE+MARK_TOP-y
        need(whole(offset,0,(N*STRIDE-th) if page==FOREGROUND else 0),"article_offset_unverified")
        answers.append((page,offset))
    need(answers and all(x==answers[0] for x in answers),"article_optical_offsets_disagree")
    page,offset=answers[0]
    origin=(ox,oy)
    return Seen(page,offset,offset//STRIDE,origin,_content(raw,layout,origin,page,offset))


@dataclass(frozen=True,slots=True)
class Step:
    # Times in milliseconds relative to the native collective CPU window,
    # using already verified QPC on the same owned window. Nothing is sent.
    index:int
    key:int
    input_ms:int
    probe_ms:int
    output:Seen


def _hex(value):
    return type(value) is str and SHA_RE.fullmatch(value) is not None


def reference_sha256(rows):
    """Hash a *separately reviewed* native raster manifest. Does not approve it.

    A review must already have verified real fixture text from the pinned
    inputs at each entry. Do not generate the approved digest from the same
    prequalification or timed data given to the two consumer gates.
    """
    need(type(rows) is tuple and 5<=len(rows)<=17,"article_reviewed_text_reference_unavailable")
    keys=[]
    for row in rows:
        need(type(row) is tuple and len(row)==3,"article_reviewed_text_reference_malformed")
        slot,offset,digest=row
        need(whole(slot,0,FOREGROUND) and whole(offset,0,N*STRIDE-VIEW[1]) and
             (slot==FOREGROUND or offset==0) and _hex(digest),"article_reviewed_text_reference_malformed")
        keys.append((slot,offset))
    need(tuple(keys)==tuple(sorted(set(keys))) and tuple(keys[:5])==tuple((i,0) for i in range(5)) and
         len({h for _,_,h in rows})==len(rows),
         "article_reviewed_text_reference_malformed")
    identity={"policy":RASTER_POLICY,"region":TEXT_RECT,"scene":BODIES_SHA,"rows":rows}
    return sha256(json.dumps(identity,separators=(",",":"),ensure_ascii=True).encode("ascii")).hexdigest()


def _reviewed_refs(rows,approved):
    need(_hex(approved) and reference_sha256(rows)==approved,"article_reviewed_text_reference_unavailable")
    return {(s,o):h for s,o,h in rows}


def _check_text(s,refs):
    need(type(s) is Seen and whole(s.slot,0,FOREGROUND) and whole(s.offset,0,N*STRIDE-VIEW[1])
         and _hex(s.content_sha256) and refs.get((s.slot,s.offset))==s.content_sha256,
         "article_text_raster_differs_from_reviewed_reference")


def _trace(before,events,end,refs):
    need(type(before) is Seen and whole(before.slot,FOREGROUND,FOREGROUND) and
         whole(before.offset,0,0) and whole(before.section_at_top,0,0) and
         type(before.page_origin) is tuple and len(before.page_origin)==2 and
         all(whole(x,0,4096) for x in before.page_origin)
         and type(events) is tuple and len(events)==len(ACTIONS),"article_wrong_start_or_input_count")
    _check_text(before,refs)
    trail=[]
    prev=0
    for i,(ev,(when,key,probe)) in enumerate(zip(events,ACTIONS,strict=True)):
        need(type(ev) is Step and whole(ev.index,i,i) and whole(ev.key,key,key) and
             whole(ev.input_ms,when-INPUT_SLOP_MS,when+INPUT_SLOP_MS) and
             whole(ev.probe_ms,probe-PROBE_SLOP_MS,probe+PROBE_SLOP_MS),"article_key_or_probe_schedule_changed")
        d=ev.output
        need(type(d) is Seen and whole(d.slot,FOREGROUND,FOREGROUND) and d.page_origin==before.page_origin and
             whole(d.offset,0,N*STRIDE-VIEW[1]) and whole(d.section_at_top,d.offset//STRIDE,d.offset//STRIDE),
             "article_focus_or_viewport_changed")
        _check_text(d,refs)
        dist=(d.offset-prev)*(1 if key==0x22 else -1)
        need(400<=dist<=650,"article_page_movement_missing_or_outside_preregistered_band")
        trail.append((d.offset,d.section_at_top))
        prev=d.offset
    need(type(end) is Seen and end==events[-1].output,"article_end_view_changed")
    _check_text(end,refs)
    # From one exact independently reviewed route/offset reference for every
    # proved checkpoint. Extra possible article scenes cannot be selected
    # once the intended output is fixed.
    need(set(refs)=={*((i,0) for i in range(5)),*((FOREGROUND,off) for off,_ in trail)},
         "article_reviewed_text_reference_scope_changed")
    return tuple(trail)


def _check_cohort(cohort):
    need(cohort is None or (type(cohort) is str and cohort==REVIEW_COHORT),
         "article_unknown_prequalification_cohort")


def _trace_key(trail,ref_sha,cohort=None):
    _check_cohort(cohort)
    shape={"fixture":"script-free-owned-article-v1","scene":BODIES_SHA,"actions":ACTIONS,
           "rasterReviewSha256":ref_sha,"settledOffsets":trail}
    if cohort==REVIEW_COHORT:
        shape.update(cohort=REVIEW_COHORT,roles=REVIEW_ROLES)
    return sha256(json.dumps(shape,separators=(",",":"),ensure_ascii=True).encode("ascii")).hexdigest()


def lock_prequalification(traces, *, cohort=None, reviewed_reference=None, approved_reference_sha256=None):
    """Compare separate unscored optical prequalification samples, not provider attestation.

    Expected offsets and section IDs must be bound here before any scored
    timing. The markup does not guess Windows PageDown distance or add snap.
    """
    _check_cohort(cohort)
    roles=REVIEW_ROLES if cohort==REVIEW_COHORT else ROLES
    need(type(traces) is dict and (tuple(traces)==roles if cohort==REVIEW_COHORT else set(traces)==set(roles)),
         "article_three_prequalification_roles_required")
    refs=_reviewed_refs(reviewed_reference,approved_reference_sha256)
    paths=[]
    for key in roles:
        sample=traces[key]
        need(type(sample) is tuple and len(sample)==3,"article_prequalification_receipt_malformed")
        paths.append(_trace(*sample,refs))
    need(all(x==paths[0] for x in paths),"article_prequalification_visible_offsets_differ")
    result={"fixture":"script-free-owned-article-v1","expectedTrace":paths[0],
            "expectedTraceSha256":_trace_key(paths[0],approved_reference_sha256,cohort),
            "rasterReviewSha256":approved_reference_sha256,
            "nativeVerified":False,"comparativeScore":None}
    if cohort==REVIEW_COHORT:
        result.update(cohort=REVIEW_COHORT,roles=list(REVIEW_ROLES))
    return result


def check_against_frozen(before,events,end,approved_trace_sha256, *, cohort=None,
                         reviewed_reference=None, approved_reference_sha256=None):
    need(type(approved_trace_sha256) is str and SHA_RE.fullmatch(approved_trace_sha256) is not None,
         "article_approved_trace_unavailable")
    refs=_reviewed_refs(reviewed_reference,approved_reference_sha256)
    value=_trace(before,events,end,refs)
    need(_trace_key(value,approved_reference_sha256,cohort)==approved_trace_sha256,
         "article_visible_result_differed_from_frozen_prequal")
    return {"structuralMatch":True,"sections":[s for _,s in value],"finalOffsetPx":value[-1][0],
            "nativeVerified":False,"gpuQualified":False,"energyQualified":False,"comparativeScore":None}


def retention_visible(before,after,finished,final_foreground, *, reviewed_reference=None,
                      approved_reference_sha256=None):
    """Check visible unique 0..4 each side; relies on caller's real native sweeps.

    Never infers background process liveness, hidden tabs or DOM identity.
    """
    want={"fixtureDeliveries":5,"sameDocumentInstanceVerified":False,"continuousBackgroundLivenessVerified":False}
    need(type(finished) is dict and finished==want,"article_http_order_or_revisit_changed")
    refs=_reviewed_refs(reviewed_reference,approved_reference_sha256)
    for rows in (before,after):
        need(type(rows) is tuple and len(rows)==5 and all(type(r) is Seen and whole(r.slot,i,i)
             and (i==FOREGROUND or r.offset==r.section_at_top==0)
             and r.page_origin==rows[0].page_origin for i,r in enumerate(rows)),"article_retained_route_not_witnessed")
        for r in rows:
            _check_text(r,refs)
    need(type(final_foreground) is Seen and after[FOREGROUND]==final_foreground and
         before[FOREGROUND].offset==0 and all(a.page_origin==b.page_origin for a,b in zip(before,after)),
         "article_retained_geometry_changed")
    return {"visibleFixtureDocuments":5,"sameDocumentInstanceVerified":False,"continuousBackgroundLivenessVerified":False}
