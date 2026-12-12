from unittest import TestCase,mock
import struct
import emi_windows as m

def name(s="Sample rail"): return s.encode("utf-16-le")+b"\0\0"

def v1():
    n=name()
    return struct.pack("<I",0)+bytes(64)+struct.pack("<HH",2,len(n))+n

def v2():
    rows=[name("one"),name("two")]
    prefix=bytes(64)+struct.pack("<HH",1,len(rows))
    return prefix+b"".join(struct.pack("<IH",0,len(n))+n for n in rows)

def series():
    # One pWh increment represents 3.6 nanojoules. Fixture emits 18 W for
    # two seconds, to verify the conversions without an installed meter.
    return tuple(m.Reading(1_000_000_000+i*1_000_000_000,
                            1_010_000_000+i*1_000_000_000,
                            90+i*5_000_000_000,1+i*10_000_000) for i in range(3))

class EMI(TestCase):
    def test_metadata_versions_and_packed_v2_alignment(self):
        self.assertEqual(m.metadata_count(1,v1()),1)
        self.assertEqual(m.metadata_count(2,v2()),2)
        for version,raw in ((0,v1()),(1,v1()[:-2]),(1,v1()+bytes(6)),
                            (1,bytes([1])+v1()[1:]),(2,v2()[:-2]),
                            (2,v2()[:66]+b"\xff\xff"+v2()[68:])):
            with self.assertRaises(m.Hold):
                m.metadata_count(version,raw)
    def test_device_interval_and_scope(self):
        out=m.estimate_meter_interval(series())
        self.assertEqual(out["energyJ"],36)
        self.assertEqual(out["meanPowerW"],18)
        self.assertEqual(out["meterIntervalSeconds"],2)
        self.assertFalse(out["cpuAligned"])
    def test_stale_reset_and_implausible_sampling_rejected(self):
        a,b,c=series()
        for row in ((a,c),(a,b,b),(a,c,b),(a,b,c._replace(meter_100ns_ticks=100_000_000)),
                    (a,b,c._replace(counter_picowatt_hours=b.counter_picowatt_hours-1)),
                    (a,b,c._replace(sequence_ns_right=c.sequence_ns_left+151_000_000)),
                    (a,b,c._replace(counter_picowatt_hours=2**58))):
            with self.assertRaises(m.Hold):
                m.estimate_meter_interval(row)
    def test_zero_difference_is_not_promoted_to_zero_watts(self):
        a,b,c=series()
        with self.assertRaisesRegex(m.Hold,"no_positive_meter_resolution"):
            m.estimate_meter_interval((a,b._replace(counter_picowatt_hours=a.counter_picowatt_hours),
                                       c._replace(counter_picowatt_hours=a.counter_picowatt_hours)))
    def test_discovery_fails_closed_on_absent_or_unauthorized_hardware(self):
        with mock.patch.object(m,"_api",return_value=(None,None)),mock.patch.object(m,"_paths",return_value=()):
            self.assertIsNone(m.survey()["meanPowerW"])
            with self.assertRaisesRegex(m.Hold,"no_present_emi_device"):
                with m.open_meter(): pass
        with mock.patch.object(m.os,"name","posix"):
            self.assertEqual(m.survey()["reason"],"requires_windows")
