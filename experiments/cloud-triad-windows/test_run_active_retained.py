from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import json
import unittest

import active_switch_contract as contract
from run_active_retained import CAPTURE_OFFSET_NS, exact_payload_pins, failure, project, success, switch_bracket, wait_until


def token(i): return f"{i:032x}"


class QPC:
    def __init__(self): self.tick = 8_000_000_000
    def __call__(self): return self.tick
    def sleep(self, value): self.tick += round(value*1e9)


class Job:
    def __init__(self,clock,*,lost_at=None):
        self.clock=clock
        self.api=object()
        self.lost_at=lost_at
        self.samples=[]
        self.mem=[]
    def assert_foreground(self,hwnd):
        if hwnd != 42 or self.lost_at is not None and self.clock()>=self.lost_at:
            raise contract.Hold("timed_scope_or_focus_changed")
    def cpu_sample(self):
        t=self.clock()
        self.samples.append(t)
        self.clock.tick += 100
        return {"left_ns":t,"right_ns":t+100,"usage_100ns":t//1000,"active_processes":4,"total_processes":5}
    def memory_sample(self):
        t=self.clock()
        self.mem.append(t)
        return {"before_ns":t+100,"after_ns":t+1000,"processes":4,
                "private_working_set_bytes":120*1048576}


class Ledger:
    def __init__(self,clock,*,wrong_time=False,late=False):
        self.clock=clock
        self.wrong_time=wrong_time
        self.late=late
        self.active=None
        self.steps=[]
    def arm_step(self,ordinal,earliest,deadline):
        self.active=deadline
        self.steps.append((ordinal,earliest,deadline))
    def finish_step(self,deadline):
        assert deadline==self.active
        if self.wrong_time:
            return self.clock()-1
        if self.late:
            return deadline+140_000_000
        self.clock.tick += 60_000_000 if len(self.steps)%2 else 300_000_000
        return self.clock()


class Oracle:
    def __init__(self,clock,*,fail_at=None,slow_at=None):
        self.clock=clock
        self.fail_at=fail_at
        self.slow_at=slow_at
        self.steps=[]
    def viewport_binding(self): return (20,50,890,615,96)
    def capture(self,slot):
        t=self.clock()
        self.steps.append((slot,t))
        self.clock.tick += 205_000_000 if slot==self.slow_at else 37_000_000
        return t,self.clock(),slot!=self.fail_at


class Driver(unittest.TestCase):
    def construct(self,*,lost=None,fail=None,slow=None,wrong_time=False,late=False):
        clock=QPC()
        self.clock=clock
        self.initial=clock()
        self.job=Job(clock,lost_at=None if lost is None else self.initial+lost)
        self.ledger=Ledger(clock,wrong_time=wrong_time,late=late)
        self.oracle=Oracle(clock,fail_at=fail,slow_at=slow)
        self.pins=exact_payload_pins()
        self.sent=[]
        def send(api,packet):
            assert api is self.job.api
            self.sent.append((clock(),packet))
            clock.tick+=500_000
        native=SimpleNamespace(_keys=send)
        self.scope=contract.Scope("dexerion",token(1),token(2),token(3),
                                  contract.STOCK_SOURCE,contract.STOCK_TREE,True,True,True,True)
        docs=tuple(token(i+10) for i in range(10))
        return lambda:switch_bracket(native,self.job,42,self.scope,self.ledger,self.oracle,docs,token(4),
                                      self.pins,clock=clock,sleep=clock.sleep)

    def test_20_fixed_inputs_and_capture_offsets_despite_asymmetric_ack_time(self):
        reference,inputs,marks,frames,resources=self.construct()()
        self.assertEqual(resources,(60_000_000,120*1048576))
        self.assertEqual(self.job.samples,[self.initial,self.initial+100+60_000_000_000])
        self.assertEqual(self.job.mem,[self.initial+200+60_000_000_000])
        self.assertEqual(len(self.sent),20)
        self.assertTrue(all(packet==contract.CTRL_TAB for _,packet in self.sent))
        self.assertEqual([t for t,_ in self.sent],[p.due_ns for p in contract.schedule(self.initial+100)])
        self.assertEqual([t for _,t in self.oracle.steps],[p.due_ns+CAPTURE_OFFSET_NS for p in contract.schedule(self.initial+100)])
        self.assertEqual([f.slot for f in frames],list(range(10))*2)
        self.assertEqual([m.mark_number for m in marks],[3]*10+[4]*10)
        self.assertTrue(reference.original_owned_bracket_validated)

    def test_no_cpu_or_memory_end_if_mid_run_loses_foreground(self):
        run=self.construct(lost=3_000_000_000)
        with self.assertRaisesRegex(contract.Hold,"timed_scope_or_focus_changed"):
            run()
        self.assertEqual(len(self.sent),1)
        self.assertEqual(self.job.mem,[])

    def test_invalid_optical_payload_and_overwide_capture_never_retry(self):
        for kwargs,cause in (({'fail':0},"native_fixture_payload_unverified"),({'slow':0},"witness_clock_or_timeout")):
            with self.subTest(**kwargs):
                run=self.construct(**kwargs)
                with self.assertRaisesRegex(contract.Hold,cause):
                    run()
                self.assertEqual(len(self.sent),1)
                self.assertEqual(len(self.oracle.steps),1)

    def test_ack_before_actual_send_never_captures(self):
        run=self.construct(wrong_time=True)
        with self.assertRaisesRegex(contract.Hold,"activation_not_bound_to_input"):
            run()
        self.assertEqual(self.oracle.steps,[])

    def test_frozen_clock_refuses_instead_of_spinning(self):
        with self.assertRaisesRegex(contract.Hold,"dispatch_clock_regressed"):
            wait_until(10,20,lambda:None,clock=lambda:5,sleep=lambda _:None)

    def test_ack_after_fixed_deadline_cannot_move_native_capture(self):
        run=self.construct(late=True)
        with self.assertRaisesRegex(contract.Hold,"activation_not_bound_to_input"):
            run()
        self.assertEqual(len(self.sent),1)
        self.assertEqual(self.oracle.steps,[])

    def test_projection_rejects_duplicate_keys_and_unrecognized_status_code(self):
        with TemporaryDirectory() as tmp:
            p=Path(tmp)/"receipt.json"
            p.write_text('{"cpu":17,'+json.dumps(success())[1:])
            self.assertEqual(project(p,0)[1],1)
            p.write_text(json.dumps(success()))
            for n in (False,2,255):
                self.assertEqual(project(p,n)[1],1)

    def test_output_is_closed_and_native_return_must_match(self):
        self.assertEqual(len(set(exact_payload_pins())),10)
        with TemporaryDirectory() as tmp:
            path=Path(tmp)/"receipt.json"
            for r,rc,expected in ((success(),0,0),(success(),1,1),
                   (failure("wrong secret text","edge"),1,1),
                   ({**success(),"rawDevice":"never accepted"},0,1)):
                path.write_text(json.dumps(r))
                out,status=project(path,rc)
                self.assertEqual(status,expected)
                self.assertNotIn("wrong secret text",json.dumps(out))
                self.assertNotIn("rawDevice",out)
                self.assertTrue(all(out[k] is None for k in ("comparativeScore","cpu","ram","gpu","power")))
