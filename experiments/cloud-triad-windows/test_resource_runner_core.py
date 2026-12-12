from unittest import TestCase
import resource_runner_core as core

class Clock:
    t=1_000_000
    def __call__(self): return self.t
    def sleep(self,s): self.t+=round(s*1e9)

class Job:
    def __init__(self,clock):
        self.clock=clock
        self.calls=[]
    def assert_foreground(self,hwnd):
        if hwnd!=7: raise ValueError("unowned")
    def cpu_sample(self):
        a=self.clock()
        usage=((a-1_000_000)//1000)
        self.clock.t+=100
        self.calls.append(("CPU",a))
        return {"left_ns":a,"right_ns":a+100,"usage_100ns":usage,
                "total_processes":3,"active_processes":2}
    def memory_sample(self):
        b=self.clock()
        self.calls.append(("RAM",b))
        return {"before_ns":b,"after_ns":b+200,"private_working_set_bytes":12345678,"processes":2}

class Stub:
    def __init__(self,*,before=False,after=False):
        self.before,self.after=before,after
        self.closed=0
    def start(self,*_):
        if self.before: raise ValueError
    def stop(self,job,*_):
        assert job.calls[-1][0]=="RAM"
        if self.after: raise ValueError
        return {"state":"qualified_device_channel_test_only"}
    def close(self): self.closed+=1

class RunnerMock(TestCase):
    def test_cpu_and_ram_present_both_optional_absent(self):
        c=Clock(); j=Job(c)
        got=core.collect(j,7,clock=c,wait=c.sleep)
        self.assertEqual(got["ownedCpuMilliPercentagePointInterval"],[9999,10000])
        self.assertEqual(got["ownedPrivateResidentBytes"],12345678)
        self.assertIsNone(got["gpu"]["value"])
        self.assertIsNone(got["power"]["value"])
        self.assertEqual([k for k,t in j.calls],["CPU","CPU","RAM"])
    def test_optional_failures_do_not_change_primary_sample_or_create_zeroes(self):
        c=Clock(); j=Job(c)
        gpu=Stub(before=True); meter=Stub(after=True)
        g=core.collect(j,7,clock=c,wait=c.sleep,gpu=gpu,meter=meter)
        self.assertEqual(g["gpu"]["reason"],"hardware_start_rejected")
        self.assertEqual(g["power"]["reason"],"hardware_measurement_rejected")
        self.assertEqual(gpu.closed,1)
        self.assertEqual(meter.closed,1)
    def test_frozen_clock_refuses_and_closes_device(self):
        c=Clock(); j=Job(c); m=Stub()
        with self.assertRaisesRegex(core.Hold,"runner_monotonic_clock_stalled"):
            core.collect(j,7,meter=m,clock=c,wait=lambda _:None)
        self.assertEqual(m.closed,1)
