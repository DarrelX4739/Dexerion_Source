import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from contextlib import contextmanager
from unittest.mock import patch

import qualify_retained as q
import run_win_triad as v6
from retained_fixture import Hold as FixtureHold, Ledger, Reason

def urls(port="38751", seed="b"*32):
    return tuple(f"http://127.0.0.1:{port}/retained-tabs/{seed}/{i:02}" for i in range(10))


class QualifyTest(unittest.TestCase):
    def test_only_one_minted_origin_and_ten_ordered_paths(self):
        group = urls()
        self.assertIs(q.validate_routes(group), group)
        for candidate in (list(group), group[:-1], group[::-1], (*group[:-1],group[0]), urls("99999"),
                          urls("03875"), urls(seed="B"*32), (*group[:-1],urls("38752")[-1]),
                          (*group[:-1],urls(seed="c"*32)[-1]), (*group[:-1],group[-1]+"?"),
                          (*group[:-1],group[-1].replace("127.0.0.1", "localhost")),
                          (*group[:-1],group[-1].replace("http://","http://user:pw@"))):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(v6.Hold,"fixture_routes_invalid"):
                q.validate_routes(candidate)

    def test_native_start_preserves_v6_flags_but_supplies_no_external_url(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            group = urls()
            for role in v6.BROWSER:
                args = q.launch_args(role,path,"1.0.0",group)
                old = v6.window_args(role,path,"1.0.0","http://127.0.0.1:38751/comparison-diagnostic/"+"b"*32,diagnose=True)
                self.assertEqual(args,old[:-1])
                self.assertFalse(any(arg.startswith("http") for arg in args))
            self.assertEqual(json.loads((path/"settings.json").read_text()),
                             {"welcomeDaily":False,"whatsNewSeenVersion":"1.0.0"})

    def test_input_uses_only_fixed_owned_chords_and_generated_routes(self):
        events = []
        live = True
        def check(hwnd):
            self.assertEqual(hwnd,5)
            if not live:
                raise v6.Hold("lost")
            events.append("foreground")
        def inject(api, packets):
            self.assertEqual(api,4)
            events.append(packets)
        native = SimpleNamespace(_keys=inject)
        job = SimpleNamespace(api=4, assert_foreground=check)
        keys = q.RetainedInput(native, job, 5, urls(), sleeper=lambda _:None)
        for v in (0,True,1,2,"1",10):
            with self.assertRaises(v6.Hold):
                keys.open_next(v)
        with self.assertRaises(v6.Hold):
            keys.cycle()
        self.assertEqual(events,[])
        live = False
        with self.assertRaisesRegex(v6.Hold,"lost"):
            keys.start_existing()
        self.assertEqual(events,[])
        live = True
        keys.start_existing()
        with self.assertRaises(v6.Hold):
            keys.start_existing()
        self.assertEqual(len(events),9)
        self.assertEqual(events[1],((17,0,0),(76,0,0),(76,0,2),(17,0,2)))
        self.assertEqual("".join(chr(j[1]) for j in events[4] if j[2]==4),urls()[0])
        self.assertEqual(events[7],((13,0,0),(13,0,2)))
        for i in range(1,10):
            keys.open_next(i)
        keys.cycle()
        self.assertEqual(len(events),120)
        self.assertEqual(events[10],((17,0,0),(84,0,0),(84,0,2),(17,0,2)))
        self.assertEqual(events[13],((17,0,0),(76,0,0),(76,0,2),(17,0,2)))
        self.assertEqual("".join(chr(j[1]) for j in events[16] if j[2]==4),urls()[1])
        self.assertEqual(events[-2],((17,0,0),(9,0,0),(9,0,2),(17,0,2)))

    def test_focus_loss_after_open_prevents_address_and_typing(self):
        state = {"keys":0}
        def check(_):
            if state["keys"] > 3:
                raise v6.Hold("lost")
        def send(_, __):
            state["keys"] += 1
        io = q.RetainedInput(SimpleNamespace(_keys=send),
            SimpleNamespace(api=None,assert_foreground=check),5,urls(),sleeper=lambda _:None)
        io.start_existing()
        with self.assertRaisesRegex(v6.Hold,"lost"):
            io.open_next(1)
        self.assertEqual(state["keys"],4)

    def test_pre_and_post_require_each_distinct_expected_document(self):
        lab = Ledger(10)
        def marker(n,i):
            return dict(page=lab.keys[i],doc=f"{i:032x}",n=n,w=890,h=615,dpr=1000)
        for i in range(10):
            lab.deliver(i,lambda:True)
            lab.mark(i,marker(1,i))
        stage_n = iter(([(2,i) for i in range(10)]+[(3,i) for i in range(10)]))
        def cycle():
            n,i = next(stage_n)
            lab.mark(i,marker(n,i))
        keys = SimpleNamespace(cycle=cycle)
        pauses=[]
        q.sweep(lab,keys,"pre",sleeper=pauses.append)
        lab.advance("timed")
        q.sweep(lab,keys,"post",sleeper=pauses.append)
        self.assertEqual(pauses,[q.TAB_SWITCH_SETTLE_SECONDS]*18)
        self.assertGreater(q.TAB_SWITCH_SETTLE_SECONDS,.35)
        lab.advance("done")
        self.assertEqual(lab.receipt()["tabCount"],10)
        self.assertTrue(lab.receipt()["documentIdentityPreserved"])

    def test_sweep_requires_marker_before_next_input(self):
        steps = []
        def missing(n):
            steps.append(("wait",n))
            raise FixtureHold("miss")
        lab = SimpleNamespace(advance=lambda p:steps.append(p),wait_count=missing)
        keys = SimpleNamespace(cycle=lambda:steps.append("cycle"))
        with self.assertRaises(FixtureHold):
            q.sweep(lab,keys,"pre")
        self.assertEqual(steps,["pre","cycle",("wait",1)])

    def fixture_bracket(self):
        return (dict(left_ns=0,right_ns=0,usage_100ns=10,total_processes=1,active_processes=1),
            dict(left_ns=q.BRACKET_NS,right_ns=q.BRACKET_NS,usage_100ns=50,total_processes=2,active_processes=1),
            dict(before_ns=q.BRACKET_NS,after_ns=q.BRACKET_NS+10,private_working_set_bytes=1024,processes=1))

    def test_validate_bounded_collector_properties_without_exposing_numbers(self):
        fixture = self.fixture_bracket()
        self.assertIs(q.validate_bracket(*fixture),True)
        first,last,mem = fixture
        for mutant in ((first,{**last,"left_ns":q.BRACKET_NS-1},mem),
                       (first,{**last,"right_ns":q.BRACKET_NS+q.MAX_BRACKET_OVERRUN_NS+1},mem),
                       (first,{**last,"usage_100ns":5},mem),
                       (first,{**last,"total_processes":0},mem),
                       (first,last,{**mem,"processes":0}),
                       (first,last,{**mem,"before_ns":q.BRACKET_NS+q.MAX_RAM_START_LAG_NS+1,
                                      "after_ns":q.BRACKET_NS+q.MAX_RAM_START_LAG_NS+2}),
                       (first,last,{**mem,"after_ns":q.BRACKET_NS+q.MAX_RAM_BRACKET_NS+1}),
                       (first,last,{**mem,"before_ns":q.BRACKET_NS-1})):
            with self.assertRaises(v6.Hold):
                q.validate_bracket(*mutant)

    def test_quiet_order_samples_owned_cpu_then_ram_before_postwork(self):
        first,last,mem = self.fixture_bracket()
        samples, events, time = iter([first,last]), [], [0]
        def sleep(t):
            time[0] += round(t * 1e9)
        def cpu():
            events.append("cpu")
            return next(samples)
        def memory():
            events.append("ram")
            return mem
        job = SimpleNamespace(assert_foreground=lambda hwnd:events.append(hwnd),cpu_sample=cpu,memory_sample=memory)
        self.assertIs(q.quiet_bracket(job,42,clock=lambda:time[0],sleeper=sleep),True)
        self.assertEqual(events[:2],[42,"cpu"])
        self.assertEqual(events[-3:],[42,"cpu","ram"])
        self.assertEqual(time[0],q.BRACKET_NS)
        self.assertNotIn("capture",events)

    def test_full_arm_orders_exits_and_phase_boundaries(self):
        lab=Ledger(10)
        events=[]
        def marker(n,i):
            return dict(page=lab.keys[i],doc=f"{i:032x}",n=n,w=890,h=615,dpr=1000)
        class FakeKeys:
            def __init__(self,*_):
                pass
            def start_existing(self):
                events.append("navigated_existing")
                self.open_next(0)
            def open_next(self,slot):
                lab.deliver(slot,lambda:True)
                lab.mark(slot,marker(1,slot))
            def cycle(self):
                n={"pre":2,"post":3}[lab.phase]
                lab.mark(len(lab.marks),marker(n,len(lab.marks)))
        @contextmanager
        def server(_,count):
            self.assertEqual(count,10)
            try:
                yield lab,urls()
            finally:
                events.append("http_closed")
        class Job:
            def __init__(self,*_):
                pass
            def __enter__(self):
                return self
            def __exit__(self,*_):
                events.append("job_drained")
            def window(self,timeout):
                return 1
            def activate(self,*args,**kw):
                events.append("activated")
            def close(self,hwnd):
                events.append(("closing",lab.phase))
            def assert_foreground(self,hwnd):
                pass
        def scene(callback,*_):
            events.append((callback.__name__,lab.phase))
        def quiet(*_):
            events.append(("bracket",lab.phase))
        native=SimpleNamespace(OwnedJob=Job)
        spec={"path":Path("unused"),"version":"1.0.0"}
        stages=[]
        with patch.object(q,"retained_server",server), patch.object(q.v6,"ensure_assets"), \
             patch.object(q,"RetainedInput",FakeKeys), patch.object(q,"quiet_bracket",quiet), \
             patch.object(q,"native_scene",scene), patch.object(q.time,"sleep"):
            self.assertIs(q.qualify_arm(native,"dexerion",spec,stages.append),True)
        self.assertEqual(stages,list(q.ARM_STAGES))
        self.assertEqual(events,["activated","navigated_existing",("fit","setup"),("endpoint","pre"),
                         ("bracket","timed"),("endpoint","timed"),("endpoint","post"),
                         ("closing","done"),"job_drained","http_closed"])

    def test_scope_rejects_any_unpinned_host_or_checkout_context(self):
        env={"GITHUB_ACTIONS":"true","GITHUB_EVENT_NAME":"push","GITHUB_RUN_ATTEMPT":"1",
             "GITHUB_REPOSITORY":q.REPOSITORY,"GITHUB_REF":"refs/heads/E-dev",
             "RUNNER_ENVIRONMENT":"github-hosted","RUNNER_OS":"Windows","RUNNER_ARCH":"X64",
             "ImageOS":q.natural.HOST[0],"ImageVersion":q.natural.HOST[1]}
        host={"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN}
        q.verified_host(env,host)
        for key in env:
            with self.assertRaises(v6.Hold):
                q.verified_host({**env,key:"unexpected"},host)
        with self.assertRaisesRegex(v6.Hold,"native_layout_unverified"):
            q.verified_host(env,{**host,"workPx":(800,600)})

    def test_caller_cannot_override_exact_admitted_v6_pins(self):
        for role, (version,digest) in q.PINNED.items():
            spec={"version":version,"sha256":digest,"appAsarSha256":q.STOCK_ASAR}
            q.check_asset_pin(role,spec,digest,q.STOCK_ASAR)
            with self.assertRaisesRegex(v6.Hold,"asset_identity_changed"):
                q.check_asset_pin(role,{**spec,"sha256":"a"*64},"a"*64,q.STOCK_ASAR)
            with self.assertRaisesRegex(v6.Hold,"asset_identity_changed"):
                q.check_asset_pin(role,{**spec,"version":"2.0.0"},digest,q.STOCK_ASAR)
        ver,digest=q.PINNED["dexerion"]
        with self.assertRaisesRegex(v6.Hold,"asset_identity_changed"):
            q.check_asset_pin("dexerion",dict(version=ver,sha256=digest,appAsarSha256="a"*64),digest,"a"*64)

    def test_receipt_is_bounded_and_never_exports_resource_values_or_raw_causes(self):
        self.assertEqual(q.bounded_reason(FixtureHold("sensitive")), "retained_fixture_unqualified")
        self.assertEqual(str(FixtureHold("private-input")), "retained_fixture_unqualified")
        self.assertEqual(q.bounded_reason(FixtureHold(Reason.DELIVERY_MISSING)), "fixture_delivery_missing")
        self.assertEqual(q.bounded_reason(v6.Hold("C:\\secret")), "native_or_setup_unavailable")
        self.assertEqual(q.bounded_reason(v6.Hold("asset_identity_changed")), "asset_identity_changed")
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"private.json"
            q.write_receipt(p,"QUALIFIED_UNSCORED","native_retained_tab_controls_passed",list(v6.BROWSER),"complete",None)
            receipt=json.loads(p.read_text())
            self.assertIs(receipt["scored"],False)
            self.assertIs(receipt["tenTabOnly"],True)
            self.assertEqual([receipt[k] for k in ("cpu","privateRam","gpu","power")],[None]*4)
            with self.assertRaises(v6.Hold):
                q.write_receipt(p,"HOLD","unexpected",[],"host",None)
            with self.assertRaises(v6.Hold):
                q.write_receipt(p,"QUALIFIED_UNSCORED","native_retained_tab_controls_passed",["edge"],"complete",None)

    @patch.object(q,"native_platform",return_value=False)
    def test_exact_entry_point_holds_before_native_on_other_host(self, _platform):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"result"
            a=["--source",v6.SOURCE,"--source-tree",v6.SOURCE_TREE,"--receipt",str(p),
               "--expected-dexerion-asar-sha","a"*64]
            for role in v6.BROWSER:
                a.extend(("--"+role,"unused","--"+role+"-version","1.0.0","--expected-"+role+"-sha","c"*64))
            self.assertEqual(q.main(a),1)
            self.assertEqual(json.loads(p.read_text())["why"],"unsupported_review_host")


if __name__=="__main__":
    unittest.main()
