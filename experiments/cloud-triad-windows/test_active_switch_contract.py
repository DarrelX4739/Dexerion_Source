import json
import unittest

import active_switch_contract as a


def key(i,size=32):
    return f"{i:0{size}x}"


def row(role="dexerion"):
    start=800_000_000
    end=start+a.WINDOW_NS
    scope=a.Scope(role,key(1),key(2),key(3),a.STOCK_SOURCE,a.STOCK_TREE,True,True,True,True)
    ref=a.Reference(start-5_000,start,end,end+5_000,end+7_000,end+100_000,True)
    docs=tuple(key(i+20) for i in range(10))
    pixels=tuple(key(i+50,64) for i in range(10))
    geom=(68,46,*a.PHYSICAL_WHDPI)
    def shot(slot,t):
        return a.SceneProof(scope.window_ticket,scope.job_ticket,t,t+70_000_000,slot,geom,pixels[slot],
                            True,True)
    d=a.Documents(key(5),pixels,docs,docs,tuple(range(10)),tuple(range(10)),(1,)*10,(1,)*10,True,True,True,
                  start-300_000_000,end+6_000_000_000,
                  shot(9,start-200_000_000),shot(9,end+7_000_000_000))
    inputs=[]; marks=[]; captures=[]
    for p in a.schedule(start):
        s=p.due_ns+30_000_000
        m=p.due_ns+120_000_000
        inputs.append(a.SendReceipt(p.ordinal,scope.window_ticket,scope.job_ticket,s,s+2_000_000,
                                    a.CTRL_TAB,4,True))
        marks.append(a.Activation(p.ordinal,p.slot,p.mark_number,d.fixture_origin_ticket,docs[p.slot],
                                  m,a.CSS,True))
        captures.append(shot(p.slot,m+40_000_000))
    return scope,ref,d,tuple(inputs),tuple(marks),tuple(captures)


def at(obj,index,**changes):
    return (*obj[:index],obj[index]._replace(**changes),*obj[index+1:])


def edit(x,index,replacement):
    return (*x[:index],replacement,*x[index+1:])


class Clock:
    def __init__(self,t): self.now=t
    def __call__(self): return self.now
    def sleep(self,dt): self.now+=round(dt*1e9)


class ActiveSwitchContract(unittest.TestCase):
    def verify_hold(self,data,why):
        self.assertEqual(a.project_arm(*data),a.held(why))

    def test_fixed_absolute_qpc_cadence_two_exact_wraps_and_closed_result(self):
        data=row()
        p=a.schedule(data[1].start_right_ns)
        self.assertEqual([r.due_ns-data[1].start_right_ns for r in p],
                         [i*2_500_000_000 for i in range(1,21)])
        self.assertEqual(tuple(r.slot for r in p),tuple(range(10))*2)
        self.assertEqual(tuple(r.mark_number for r in p),(3,)*10+(4,)*10)
        self.assertEqual(p[-1].due_ns-data[1].start_right_ns,50_000_000_000)
        self.assertEqual(a.project_arm(*data)["status"],"qualified_unscored")
        q=a.project_arm(*data); text=json.dumps(q)
        self.assertEqual(q["count"],20); self.assertEqual(q["wraps"],2)
        self.assertFalse(q["physicalResidencyProved"])
        self.assertFalse(q["continuousPresentationProved"])
        for metric in ("comparativeScore","cpu","ram","gpu","power"):
            self.assertIsNone(q[metric])
        for private in (data[0].host_ticket,data[0].window_ticket,data[2].pre_documents[0],
                        data[2].payload_oracles[0],str(data[1].start_right_ns),str(p[0].due_ns)):
            self.assertNotIn(private,text)

    def test_mock_schedule_does_not_accumulate_witness_overhead_and_maintains_focus(self):
        c=Clock(100)
        target=[]
        for r in a.schedule(100):
            ready=a.dispatch_ready(r,clock=c,sleep=c.sleep,verify_focus=lambda:None)
            self.assertEqual(ready,r.due_ns)
            target.append(ready)
            # Delay varying per step, but short enough for that step's deadline.
            c.now+=400_000_000 if r.ordinal%2 else 875_000_000
        self.assertEqual(target[-1],50_000_000_100)
        with self.assertRaisesRegex(a.Hold,"clock_or_schedule_unverified"):
            a.schedule(True)
        with self.assertRaisesRegex(a.Hold,"clock_or_schedule_unverified"):
            a.schedule(2**63-1)
        with self.assertRaisesRegex(a.Hold,"focus_changed"):
            a.dispatch_ready(a.schedule(1)[0],clock=Clock(1),sleep=lambda t:None,
                             verify_focus=lambda:False)

    def test_clock_pause_or_overrun_never_dispatches_or_retries(self):
        step=a.schedule(100)[0]
        c=Clock(step.due_ns-1)
        def oversleep(dt): c.now+=a.DISPATCH_MAX_LATE_NS+2
        with self.assertRaisesRegex(a.Hold,"deadline_missed"):
            a.dispatch_ready(step,clock=c,sleep=oversleep,verify_focus=lambda:None)
        c=Clock(step.due_ns-10)
        with self.assertRaisesRegex(a.Hold,"clock_regressed"):
            a.dispatch_ready(step,clock=c,sleep=lambda _:None,verify_focus=lambda:None)
        c=Clock(step.due_ns+a.DISPATCH_MAX_LATE_NS+1)
        with self.assertRaisesRegex(a.Hold,"deadline_missed"):
            a.dispatch_ready(step,clock=c,sleep=c.sleep,verify_focus=lambda:None)

    def test_missing_duplicate_or_extra_input_capture_or_mark_rejected(self):
        r=row()
        for i in (3,4,5):
            stream=r[i]
            for broken in (stream[:19],stream+(stream[5],),list(stream)):
                with self.subTest(i=i,broken=len(broken)):
                    self.verify_hold(edit(r,i,broken),"timed_event_count_changed")
        self.verify_hold(edit(r,3,at(r[3],6,accepted_event_count=8)),"timed_input_packet_mismatch")
        self.verify_hold(edit(r,3,at(r[3],6,packet=a.CTRL_TAB[:-1])),"timed_input_packet_mismatch")
        pkt=((0x11,False,False),*a.CTRL_TAB[1:])
        self.verify_hold(edit(r,3,at(r[3],6,packet=pkt)),"timed_input_packet_mismatch")
        self.verify_hold(edit(r,3,at(r[3],6,ordinal=5)),"timed_input_packet_mismatch")

    def test_held_when_send_or_full_capture_is_late_early_too_slow_or_different_owner(self):
        r=row(); p=a.schedule(r[1].start_right_ns)[0]; capture=r[5][0]
        for updates in (
            {"start_ns":p.due_ns-10,"end_ns":p.due_ns+10},
            {"start_ns":p.send_latest_ns,"end_ns":p.send_latest_ns+1},
            {"start_ns":p.due_ns,"end_ns":p.due_ns+a.SEND_MAX_NS+1},
        ):
            self.verify_hold(edit(r,3,at(r[3],0,**updates)),"dispatch_deadline_missed")
        self.verify_hold(edit(r,5,at(r[5],0,capture_end_ns=capture.capture_start_ns+a.CAPTURE_MAX_NS+1)),
                         "witness_clock_or_timeout")
        self.verify_hold(edit(r,5,at(r[5],0,capture_start_ns=p.witness_deadline_ns-9,
                            capture_end_ns=p.witness_deadline_ns+1)),"witness_outside_deadline")
        self.verify_hold(edit(r,5,at(r[5],0,capture_start_ns=r[4][0].received_ns-1)),
                         "witness_outside_deadline")
        self.verify_hold(edit(r,5,at(r[5],0,window_ticket=key(999))),"timed_scope_or_focus_changed")
        self.verify_hold(edit(r,3,at(r[3],0,owned_foreground_at_both_ends=False)),"timed_scope_or_focus_changed")

    def test_offsite_or_marker_only_optical_witness_never_admitted(self):
        r=row()
        for updates in (
                {"unique_full_expected_view":False},{"slot":9},
                {"oracle_payload_digest":key(77,64)},{"oracle_payload_digest":"raw sensor"},
        ):
            self.verify_hold(edit(r,5,at(r[5],0,**updates)),"native_fixture_payload_unverified")
        self.verify_hold(edit(r,4,at(r[4],0,origin_ticket=key(6))),"activation_not_bound_to_input")
        self.verify_hold(edit(r,4,at(r[4],0,validated_same_origin_nonce_full_body=False)),
                         "activation_not_bound_to_input")
        self.verify_hold(edit(r,4,at(r[4],0,received_ns=r[3][0].end_ns-1)),
                         "activation_not_bound_to_input")

    def test_missing_retention_or_reload_with_visually_identical_scene_refuses(self):
        r=row(); d=r[2]
        self.verify_hold(edit(r,2,d._replace(post_documents=d.pre_documents[:-1])),
                         "post_document_replaced")
        self.verify_hold(edit(r,2,d._replace(post_documents=(*d.pre_documents[:3],key(99),*d.pre_documents[4:]))),
                         "post_document_replaced")
        self.verify_hold(edit(r,2,d._replace(post_sweep_slots=(0,1,2,3,4,5,6,7,8,8))),
                         "original_tab_retention_unverified")
        self.verify_hold(edit(r,2,d._replace(post_deliveries=(1,)*9+(2,))),
                         "original_tab_retention_unverified")
        self.verify_hold(edit(r,2,d._replace(pre_sweep_slots=(False,*range(1,10)))),
                         "original_tab_retention_unverified")
        self.verify_hold(edit(r,2,d._replace(no_timed_fixture_gets_or_unplanned_activity=False)),
                         "unexpected_timed_delivery_or_activation")
        self.verify_hold(edit(r,4,at(r[4],9,document_ticket=key(999))),"timed_document_replaced")
        self.verify_hold(edit(r,4,at(r[4],10,mark_number=3)),"activation_out_of_order")
        self.verify_hold(edit(r,4,at(r[4],10,slot=1)),"activation_out_of_order")

    def test_geometry_and_full_counter_boundary_fail_closed(self):
        r=row()
        for args in ((69,46,890,615,96),(68,46,889,615,96),(68,46,890,615,120)):
            self.verify_hold(edit(r,5,at(r[5],4,physical_geometry=args)),"target_geometry_unverified")
        self.verify_hold(edit(r,4,at(r[4],4,css_geometry=(890,614,1000))),"target_geometry_unverified")
        ref=r[1]
        self.verify_hold(edit(r,1,ref._replace(end_left_ns=ref.end_left_ns-1)),"native_bracket_unverified")
        self.verify_hold(edit(r,1,ref._replace(ram_start_ns=ref.end_right_ns+a.MAX_RAM_START_LAG_NS+1)),
                         "ram_endpoint_unbound")
        self.verify_hold(edit(r,1,ref._replace(original_owned_bracket_validated=False)),
                         "native_bracket_unverified")
        self.verify_hold(edit(r,0,r[0]._replace(original_owned_job_drained=False)),"active_scope_unverified")
        self.verify_hold(edit(r,2,r[2]._replace(post_sweep_end_ns=r[2].after_scene.capture_end_ns)),
                         "witness_outside_deadline")
        self.verify_hold(edit(r,2,r[2]._replace(pre_sweep_end_ns=r[2].before_scene.capture_end_ns)),
                         "witness_outside_deadline")
        self.verify_hold(edit(r,0,r[0]._replace(closed_timed_input_and_capture_observers=False)),
                         "active_scope_unverified")

if __name__=="__main__":
    unittest.main()
