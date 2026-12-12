"""Bounded out-of-process EMI worker; a stuck driver cannot stall CPU/RAM."""
import multiprocessing as mp
import emi_windows as emi

KNOWN_HOLDS=frozenset({
    "requires_windows","meter_discovery_unavailable","meter_enumeration_refused",
    "meter_interface_detail_refused","too_many_meter_interfaces","no_present_emi_device",
    "multiple_emi_devices_unreviewed","multiple_emi_channels_unreviewed",
    "meter_device_unverified","meter_channel_unverified","meter_provider_open_refused",
    "meter_provider_read_refused","meter_native_read_unavailable","meter_interface_unsupported",
    "meter_metadata_invalid","meter_window_over_budget","meter_worker_start_timeout",
    "meter_worker_start_rejected","meter_worker_sample_timeout","meter_worker_samples_rejected",
    "need_three_fresh_meter_samples","meter_sample_unverified","meter_stale_or_reset",
    "meter_window_not_verified","no_positive_meter_resolution","meter_usage_out_of_bounds",
    "meter_calls_not_near_cpu_edges",
})


def _collect(control,link,device,channel):
    try:
        inventory=emi.survey()
        emi.need(inventory["state"]=="present_unqualified",inventory.get("reason","meter_discovery_unavailable"))
        if device is None:
            emi.need(inventory["deviceCount"]==1,"multiple_emi_devices_unreviewed")
            device=0
        with emi.open_meter(device) as reader:
            if channel is None:
                emi.need(reader.channels==1,"multiple_emi_channels_unreviewed")
                channel=0
            points=[reader.read(channel)]
            link.send(("started",None))
            while not control.wait(1.5):
                if len(points)>=60:
                    raise emi.Hold("meter_window_over_budget")
                points.append(reader.read(channel))
            points.append(reader.read(channel))
            link.send(("samples",tuple(points)))
    except (emi.Hold,OSError,ValueError,AttributeError) as e:
        try: link.send(("hold",e.args[0] if type(e) is emi.Hold else "meter_native_read_unavailable"))
        except (OSError,ValueError): pass
    finally:
        link.close()


class Meter:
    def __init__(self,device=None,channel=None,*,context=None):
        self._ctx=mp.get_context("spawn") if context is None else context
        self._device=device
        self._channel=channel
        self._proc=self._link=self._done=None

    def start(self,_job,_hwnd):
        self._done=self._ctx.Event()
        one,two=self._ctx.Pipe(duplex=False)
        self._link=one
        self._proc=self._ctx.Process(target=_collect,args=(self._done,two,self._device,self._channel),daemon=True)
        try:
            self._proc.start()
        finally:
            two.close()
        emi.need(one.poll(3),"meter_worker_start_timeout")
        tag,result=one.recv()
        if tag=="hold" and isinstance(result,str) and result in KNOWN_HOLDS:
            raise emi.Hold(result)
        emi.need(tag=="started","meter_worker_start_rejected")

    def stop(self,_job,_hwnd,first,last,_ram):
        self._done.set()
        emi.need(self._link.poll(3),"meter_worker_sample_timeout")
        tag,points=self._link.recv()
        if tag=="hold" and isinstance(points,str) and points in KNOWN_HOLDS:
            raise emi.Hold(points)
        emi.need(tag=="samples","meter_worker_samples_rejected")
        result=emi.estimate_meter_interval(points)
        # OS-call boundaries only, NOT a calibration to the physical meter's
        # sampled clock. Keep data as device channel observed out-of-band.
        emi.need(points[0].sequence_ns_right<=first["left_ns"] and
                 points[-1].sequence_ns_left>=last["right_ns"] and
                 first["left_ns"]-points[0].sequence_ns_left<=3_000_000_000 and
                 points[-1].sequence_ns_right-last["right_ns"]<=3_000_000_000,
                 "meter_calls_not_near_cpu_edges")
        return result

    def close(self):
        if self._done is not None:
            self._done.set()
        if self._link is not None:
            self._link.close()
            self._link=None
        proc=self._proc
        if proc is not None and proc.pid is not None:
            proc.join(timeout=.15)
            if proc.is_alive():
                proc.terminate()  # Only this exact private child, never a browser.
                proc.join(timeout=.8)
            if not proc.is_alive(): proc.close()
        self._proc=None
