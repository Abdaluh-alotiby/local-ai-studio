"""NVIDIA GPU and system telemetry via NVML and psutil.

``snapshot()`` returns a point-in-time reading. ``PeakSampler`` samples in a background thread
during a job so benchmarks report measured peaks, not estimates.

On Windows (WDDM), NVML usually cannot attribute VRAM to a single process, so VRAM figures are
device-wide. Benchmarks therefore record the idle baseline as well as the peak.
"""

from __future__ import annotations

import shutil
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

import psutil

try:
    import pynvml

    pynvml.nvmlInit()
    _NVML = True
except Exception:  # noqa: BLE001 - NVML missing means no NVIDIA driver; report unavailable
    _NVML = False


@dataclass
class GpuSnapshot:
    available: bool
    name: str | None = None
    driver: str | None = None
    cuda_driver: str | None = None
    util_percent: int | None = None
    mem_used_mb: int | None = None
    mem_total_mb: int | None = None
    temperature_c: int | None = None
    power_w: float | None = None
    power_limit_w: float | None = None
    sm_clock_mhz: int | None = None


def _handle():
    return pynvml.nvmlDeviceGetHandleByIndex(0)


def gpu_snapshot() -> GpuSnapshot:
    if not _NVML:
        return GpuSnapshot(available=False)
    h = _handle()
    mem = pynvml.nvmlDeviceGetMemoryInfo(h)
    util = pynvml.nvmlDeviceGetUtilizationRates(h)

    def safe(fn, *a):
        try:
            return fn(*a)
        except pynvml.NVMLError:
            return None

    power = safe(pynvml.nvmlDeviceGetPowerUsage, h)
    limit = safe(pynvml.nvmlDeviceGetEnforcedPowerLimit, h)
    cuda = safe(pynvml.nvmlSystemGetCudaDriverVersion_v2)
    name = pynvml.nvmlDeviceGetName(h)
    driver = pynvml.nvmlSystemGetDriverVersion()
    return GpuSnapshot(
        available=True,
        name=name.decode() if isinstance(name, bytes) else name,
        driver=driver.decode() if isinstance(driver, bytes) else driver,
        cuda_driver=f"{cuda // 1000}.{(cuda % 1000) // 10}" if cuda else None,
        util_percent=util.gpu,
        mem_used_mb=mem.used // (1024 * 1024),
        mem_total_mb=mem.total // (1024 * 1024),
        temperature_c=safe(pynvml.nvmlDeviceGetTemperature, h, pynvml.NVML_TEMPERATURE_GPU),
        power_w=round(power / 1000, 1) if power is not None else None,
        power_limit_w=round(limit / 1000, 1) if limit is not None else None,
        sm_clock_mhz=safe(pynvml.nvmlDeviceGetClockInfo, h, pynvml.NVML_CLOCK_SM),
    )


def memory_snapshot() -> dict:
    vm = psutil.virtual_memory()
    return {
        "total_mb": vm.total // 2**20,
        "used_mb": (vm.total - vm.available) // 2**20,
        "available_mb": vm.available // 2**20,
        "percent": vm.percent,
    }


def storage_snapshot(paths: dict[str, Path]) -> dict:
    out = {}
    for label, p in paths.items():
        p.mkdir(parents=True, exist_ok=True)
        du = shutil.disk_usage(p)
        out[label] = {"path": str(p), "total_gb": round(du.total / 1e9, 1), "free_gb": round(du.free / 1e9, 1)}
    return out


def process_tree_rss(pid: int) -> int:
    try:
        p = psutil.Process(pid)
        procs = [p, *p.children(recursive=True)]
    except psutil.Error:
        return 0
    total = 0
    for proc in procs:
        try:
            total += proc.memory_info().rss
        except psutil.Error:
            pass
    return total


@dataclass
class Peaks:
    samples: int = 0
    duration_s: float = 0.0
    vram_baseline_mb: int | None = None
    vram_peak_mb: int | None = None
    gpu_util_peak: int | None = None
    gpu_util_mean: float | None = None
    temp_peak_c: int | None = None
    power_peak_w: float | None = None
    power_mean_w: float | None = None
    sys_ram_used_peak_mb: int | None = None
    sys_ram_baseline_mb: int | None = None
    proc_rss_peak_mb: int | None = None
    _util_sum: float = field(default=0.0, repr=False)
    _power_sum: float = field(default=0.0, repr=False)

    def as_dict(self) -> dict:
        d = asdict(self)
        d.pop("_util_sum")
        d.pop("_power_sum")
        if self.vram_peak_mb is not None and self.vram_baseline_mb is not None:
            d["vram_peak_delta_mb"] = self.vram_peak_mb - self.vram_baseline_mb
        return d


class PeakSampler:
    """Context manager that samples GPU/RAM every ``interval`` seconds and keeps peaks."""

    def __init__(self, interval: float = 0.1, pid: int | None = None) -> None:
        self.interval = interval
        self.pid = pid
        self.peaks = Peaks()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True, name="peak-sampler")
        self._t0 = 0.0

    def __enter__(self) -> PeakSampler:
        g = gpu_snapshot()
        self.peaks.vram_baseline_mb = g.mem_used_mb
        self.peaks.sys_ram_baseline_mb = memory_snapshot()["used_mb"]
        self._t0 = time.monotonic()
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join(timeout=2)
        p = self.peaks
        p.duration_s = round(time.monotonic() - self._t0, 3)
        if p.samples:
            p.gpu_util_mean = round(p._util_sum / p.samples, 1)
            p.power_mean_w = round(p._power_sum / p.samples, 1)

    def _run(self) -> None:
        p = self.peaks

        def mx(a, b):
            return b if a is None or (b is not None and b > a) else a

        while not self._stop.is_set():
            g = gpu_snapshot()
            p.samples += 1
            p.vram_peak_mb = mx(p.vram_peak_mb, g.mem_used_mb)
            p.gpu_util_peak = mx(p.gpu_util_peak, g.util_percent)
            p.temp_peak_c = mx(p.temp_peak_c, g.temperature_c)
            p.power_peak_w = mx(p.power_peak_w, g.power_w)
            p._util_sum += g.util_percent or 0
            p._power_sum += g.power_w or 0
            p.sys_ram_used_peak_mb = mx(p.sys_ram_used_peak_mb, memory_snapshot()["used_mb"])
            if self.pid:
                p.proc_rss_peak_mb = mx(p.proc_rss_peak_mb, process_tree_rss(self.pid) // 2**20)
            self._stop.wait(self.interval)
