"""Pure tests of the active-reading native-driver boundaries. No device starts."""
import json
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import cloud_reading_fixture as f
import resource_runner_core as core
import run_article_cpu_ram as d
import test_cloud_reading_fixture as tf

METRIC={"ownedCpuMilliPercentagePointInterval":[2,5],"ownedPrivateResidentBytes":1024,
        "ownedLiveProcessesAtRamSample":2}
REF=tf.context_for(tf.ideal())


def seen(slot,offset=0):
    if "content_sha256" in f.Seen.__dataclass_fields__:
        return f.Seen(slot,offset,offset//f.STRIDE,(10,10),"1"*64)
    return f.Seen(slot,offset,offset//f.STRIDE,(10,10))


class Driver(TestCase):
    def test_routes_only_ordered_local_exact_nonce_and_no_url_escape(self):
        root="http://127.0.0.1:1234/owned-reading/"+"a"*32+"/"
        routes=tuple(root+f"{i:02}" for i in range(5))
        self.assertIs(d.checked_routes(routes),routes)
        for v in ([*routes], routes[1:]+routes[:1],
                  tuple(u.replace("127.0.0.1","127.0.0.2") for u in routes),
                  tuple(u.replace("http:","https:") for u in routes),
                  (*routes[:4],routes[-1]+"?external=x"),(*routes[:4],routes[-1]+"#y"),
                  (*routes[:4],routes[-1].replace("1234","1236")),
                  (*routes[:4],routes[-1].replace("a"*32,"c"*32))):
            with self.subTest(route=type(v)), self.assertRaises(core.Hold):
                d.checked_routes(v)
        with patch.object(d.win,"_keys") as send, self.assertRaises(core.Hold):
            d.navigate(object(),1,(*routes[:4],"https://third-party.example/"),4)
        send.assert_not_called()

    def test_geometry_rejects_two_equal_size_rectangles(self):
        self.assertEqual(d.geometry(tf.mock_ppm(4)),f.VIEW)
        with self.assertRaises((core.Hold,f.Hold)):
            d.geometry(tf.mock_ppm(4,origins=((4,44),(940,44)),width=1840,height=700))
        with self.assertRaises((core.Hold,f.Hold)):
            d.geometry(b"not pixels")

    def test_settled_brackets_do_not_sample_cpu_or_ram_in_prequalification(self):
        for measuring in (False,True):
            now=[1_000_000_000]
            events=[]
            probe=SimpleNamespace(slot=4,page_origin=(10,11),content_sha256="a"*64)
            class Job:
                def cpu_sample(self):
                    events.append("CPU")
                    return {"left_ns":now[0],"right_ns":now[0],"active_processes":2,
                            "total_processes":4,"usage_100ns":now[0]//10_000}
                def memory_sample(self):
                    events.append("RAM")
                    return {"before_ns":now[0],"after_ns":now[0]+100_000,
                            "private_working_set_bytes":1024,"processes":2}
            def sleep(seconds): now[0]+=round(seconds*1_000_000_000)
            with patch.object(d,"foreground"),patch.object(d,"see",side_effect=lambda *_:events.append("optic") or probe), \
                 patch.object(d,"key",side_effect=lambda *_:events.append("key")):
                trace,metric=d.timed(Job(),1,probe,measuring=measuring,clock=lambda:now[0],sleep=sleep)
            self.assertEqual(len(trace[1]),12)
            self.assertEqual(events.count("key"),12)
            self.assertEqual(events.count("optic"),13)
            self.assertEqual([row.input_ms for row in trace[1]],list(f.STEP_TIMES_MS))
            self.assertEqual([row.probe_ms for row in trace[1]],[a[2] for a in f.ACTIONS])
            if measuring:
                self.assertEqual(events[0],"CPU")
                self.assertEqual(events[-3:],["CPU","RAM","optic"])
                self.assertEqual(metric["ownedPrivateResidentBytes"],1024)
            else:
                self.assertNotIn("CPU",events)
                self.assertNotIn("RAM",events)
                self.assertIsNone(metric)

    def test_timed_overrun_or_wrong_owned_article_aborts(self):
        now=[1_000_000_000]
        probe=SimpleNamespace(slot=4,page_origin=(0,0))
        wrong=SimpleNamespace(slot=1,page_origin=(0,0))
        def sleeper(seconds):now[0]+=round(seconds*1_000_000_000)
        with patch.object(d,"foreground"),patch.object(d,"key"),patch.object(d,"see",return_value=wrong):
            with self.assertRaisesRegex(core.Hold,"native_optics"):
                d.timed(object(),1,probe,measuring=False,clock=lambda:now[0],sleep=sleeper)
        now[0]=1_000_000_000
        with patch.object(d,"foreground"),patch.object(d,"key",
                side_effect=lambda *_:now.__setitem__(0,now[0]+60_000_000)):
            with self.assertRaisesRegex(core.Hold,"schedule"):
                d.timed(object(),1,probe,measuring=False,clock=lambda:now[0],sleep=sleeper)

    def test_independent_optics_first_and_no_scoring_or_hardware(self):
        tick=lambda:0
        assets=SimpleNamespace(images={r:"exact-"+r for r in d.ROLES},ensure=lambda:None)
        seq=[]
        stamp="1"*64
        def arm(role,spec,area,*,expected_digest,reference):
            self.assertEqual(spec,"exact-"+role)
            self.assertIs(reference,REF)
            seq.append((role,expected_digest))
            return ((role,(),role),None if expected_digest is None else dict(METRIC))
        with patch.object(f,"lock_prequalification",return_value={"expectedTraceSha256":stamp}) as lock, \
             patch.object(f,"check_against_frozen") as admit:
            result=d.conduct(assets,Path("/fixture"),REF,run_arm=arm,clock=tick)
        self.assertEqual(seq,[(r,None) for r in d.ROLES]+[(r,stamp) for r in d.SEQUENCE])
        self.assertEqual(list(lock.call_args.args[0]),list(d.ROLES))
        self.assertEqual(lock.call_args.kwargs,{"cohort":f.REVIEW_COHORT,**REF})
        self.assertEqual(admit.call_count,6)
        self.assertEqual(tuple(result["measurements"]),d.ROLES)
        self.assertIsNone(result["gpu"])
        self.assertIsNone(result["power"])
        self.assertIsNone(result["score"])
        self.assertFalse(result["sameDocumentInstanceVerified"])
        self.assertFalse(result["continuousBackgroundLivenessVerified"])
        for role in d.ROLES:
            self.assertEqual(len(result["measurements"][role]),2)

    def test_unqualified_or_contaminated_prequal_never_samples(self):
        assets=SimpleNamespace(images={r:"exact-"+r for r in d.ROLES},ensure=lambda:None)
        calls=[]
        def arm(role,spec,area,*,expected_digest,reference):
            calls.append((role,expected_digest))
            return ((role,(),role),None)
        with patch.object(f,"lock_prequalification",side_effect=f.Hold("separate roles differ")):
            with self.assertRaisesRegex(core.Hold,"prequalification_held"):
                d.conduct(assets,Path("/fixture"),REF,run_arm=arm,clock=lambda:0)
        self.assertEqual(calls,[(r,None) for r in d.ROLES])
        def hostile(role,spec,area,*,expected_digest,reference):
            return ((role,(),role),METRIC)
        with patch.object(f,"lock_prequalification") as step:
            with self.assertRaisesRegex(core.Hold,"prequalification_held"):
                d.conduct(assets,Path("/fixture"),REF,run_arm=hostile,clock=lambda:0)
            step.assert_not_called()

    def test_exact_metric_projector_refuses_bool_unknown_fields_and_malformed_rows(self):
        def rows():
            return {r:[dict(METRIC),dict(METRIC)] for r in d.ROLES}
        for fake in ({"ownedLiveProcessesAtRamSample":True},
                     {"ownedPrivateResidentBytes":False},{"ownedCpuMilliPercentagePointInterval":[False,5]},
                     {"sourcePath":"/private/profile"}):
            a=rows()
            a["candidate"][0].update(fake)
            with self.assertRaises(core.Hold):
                d.receipt(a,"1"*64,"2"*64)
        with self.assertRaises(core.Hold):
            d.receipt({"candidate":[METRIC],"beta":[METRIC],"edge":[METRIC]},"1"*64,"2"*64)
        with self.assertRaises(core.Hold):
            json.loads('{"score":null,"score":0}',object_pairs_hook=d.unique_pairs)

    def test_final_delivery_is_checked_only_after_both_job_and_server_drain(self):
        root=Path("/scratch")
        first=seen(4)
        last=seen(4,540)
        seen_before=tuple(seen(i) for i in range(5))
        seen_after=(*seen_before[:-1],last)
        trace=(first,(),last)
        events=[]
        class Ledger:
            def advance(self,mode):events.append(mode)
            def finish(self):
                self_ok=events[-2:]==["job-end","server-end"]
                if not self_ok:
                    raise AssertionError("delivery validated before closure")
                events.append("finish")
                return {}
        ledger=Ledger()
        @contextmanager
        def fixture():
            try: yield ledger,("placeholder",)*5
            finally: events.append("server-end")
        @contextmanager
        def profile(**_):
            yield "/scratch/profile-area"
        fake=SimpleNamespace(window=lambda **_:2,activate=lambda *a,**k:None,close=lambda _:events.append("close"))
        @contextmanager
        def job(*_a,**_k):
            try: yield fake
            finally: events.append("job-end")
        with patch.object(d.tempfile,"TemporaryDirectory",side_effect=profile), \
             patch.object(f,"serve_pinned",side_effect=fixture), \
             patch.object(d,"checked_routes"),patch.object(d,"start_args"), \
             patch.object(d.win,"OwnedJob",side_effect=job),patch.object(d.time,"sleep"), \
             patch.object(d,"navigate"),patch.object(d,"fit"),patch.object(d,"ready"), \
             patch.object(d,"sweep",side_effect=(seen_before,seen_after)), \
             patch.object(d,"focus_content"),patch.object(d.q,"unique_window"), \
             patch.object(d,"see",side_effect=(first,last)), \
             patch.object(d,"timed",return_value=(trace,None)),patch.object(f,"retention_visible") as audit:
            result=d.arm("candidate",{"path":root/"Dexerion.exe"},root,expected_digest=None,reference=REF)
        self.assertEqual(result,(trace,None))
        self.assertEqual(events,["timed","verify","done","close","job-end","server-end","finish"])
        audit.assert_called_once()

    def test_no_reference_no_asset_or_arm_extraction(self):
        with patch.object(f,"lock_prequalification") as lock:
            for wrong in (None,{},{"reviewed_reference":(),"approved_reference_sha256":"2"*64},
                          {"reviewed_reference":REF["reviewed_reference"],"approved_reference_sha256":"mock"}):
                with self.assertRaisesRegex(core.Hold,"reference_unverified"):
                    d.conduct(object(),Path("/fixture"),wrong)
                lock.assert_not_called()

    def test_projector_rejects_non_owned_paths_without_opening_either(self):
        root=Path("/owned-run")
        with patch.object(d,"reviewed_scope",return_value=root),patch.object(d,"read_private") as read:
            for name in ("other.json","../secrets/example.json","private-article-reference.json"):
                self.assertEqual(d.projected(root/name,0),(dict(d.HOLD),1))
            self.assertEqual(d.projected(root/"private-article-measurement.json",False),(dict(d.HOLD),1))
            read.assert_not_called()

    def test_reference_is_canonical_bound_same_job_and_digest_validated(self):
        class ExistingPath:
            def __init__(self,p): self.path=p
            def __eq__(self,a): return self.path==a
            def resolve(self,*,strict): return self
        base=Path("/run-scope")
        canonical=ExistingPath(base/"private-article-reference.json")
        env={"GITHUB_RUN_ID":"23","ImageVersion":"20261207.335.1"}
        doc={"format":"dexerion-article-same-job-optical-reference-v1","cohort":f.REVIEW_COHORT,
             "runnerRunId":"23","runnerImage":env["ImageVersion"],"source":"independent_native_article_content_control",
             "rows":REF["reviewed_reference"],"referenceSha256":REF["approved_reference_sha256"]}
        with patch.object(d,"read_private",return_value=json.dumps(doc).encode()):
            found=d.reference_inputs(base,canonical,REF["approved_reference_sha256"],env)
            self.assertEqual(found,REF)
        for edit in ({"runnerRunId":"24"},{"runnerImage":"older"},{"source":"measured"},
                     {"rows":((4,9,"a"*64),)},{"referenceSha256":"e"*64},{"cohort":"legacy"}):
            with patch.object(d,"read_private",return_value=json.dumps(dict(doc,**edit)).encode()), \
                 self.assertRaises(core.Hold):
                d.reference_inputs(base,canonical,REF["approved_reference_sha256"],env)
