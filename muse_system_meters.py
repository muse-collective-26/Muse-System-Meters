"""[2026-12-15] Muse System Meters (Andy): CPU / RAM / GPU / VRAM / Temp (+ Pinned and Shared) for ComfyUI's top bar.
Same readings as the Muse Director's meters (muse_sysmon.py), without the Director's run reports.
CPU + RAM from psutil (ComfyUI ships it); GPU %, VRAM, temperature and power from NVIDIA's nvidia-ml-py; shared GPU
memory (Windows only) from Windows' own GPU counters; pinned RAM from ComfyUI. Anything that can't be read is hidden.

Routes:
  GET  /muse_meters/sysmon            current readings + this run's peaks
  POST /muse_meters/sysmon/run_start  a workflow started: reset the peaks, sample every second (max 4 h)
  POST /muse_meters/sysmon/run_end    the workflow finished: stop sampling, return the peaks
"""
import logging
import os
import threading
import time
import warnings

try:
    import psutil
except Exception:  # pragma: no cover - ComfyUI ships psutil
    psutil = None

_nvml = None
_nvml_tried = False
_handle = None
_lock = threading.Lock()
_peaks = {}
_sampler = {"stop": None, "thread": None, "until": 0.0}
_MAX_RUN_S = 4 * 3600


def _load_nvml():
    """Import + init NVML once; returns the module or None."""
    global _nvml, _nvml_tried, _handle
    if _nvml_tried:
        return _nvml
    _nvml_tried = True
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")   # the old "pynvml" shim warns on import
            import pynvml
        pynvml.nvmlInit()
        _handle = _pick_handle(pynvml)
        _nvml = pynvml if _handle is not None else None
    except Exception as error:
        logging.info("[Muse System Meters] NVIDIA readings not available (%s); GPU %% and Temp are hidden.", error)
        _nvml = None
    return _nvml


def _torch_index():
    try:
        import comfy.model_management as mm
        device = mm.get_torch_device()
        return (device.index or 0) if getattr(device, "type", "") == "cuda" else None
    except Exception:
        return 0


def _pick_handle(pynvml):
    """The NVML handle for the GPU ComfyUI runs on (matched by PCI bus, so CUDA_VISIBLE_DEVICES can't confuse it)."""
    index = _torch_index()
    if index is None:
        return None
    try:
        import torch
        props = torch.cuda.get_device_properties(index)
        bus_id = "%08X:%02X:%02X.0" % (props.pci_domain_id, props.pci_bus_id, props.pci_device_id)
        return pynvml.nvmlDeviceGetHandleByPciBusId(bus_id.encode())
    except Exception:
        pass
    try:
        visible = (os.environ.get("CUDA_VISIBLE_DEVICES") or "").split(",")
        if visible and visible[0].strip().isdigit():
            index = int(visible[0].strip())
        return pynvml.nvmlDeviceGetHandleByIndex(index)
    except Exception:
        return None


def _torch_vram():
    try:
        import torch
        if not torch.cuda.is_available():
            return None
        index = _torch_index() or 0
        free, total = torch.cuda.mem_get_info(index)
        return {"name": torch.cuda.get_device_name(index), "vram_used": total - free, "vram_total": total}
    except Exception:
        return None


# [2026-12-05] Rob: shared GPU memory (Windows). NVML can't see it; Windows' own GPU counters can (the numbers Task
# Manager shows). DXGI gives the adapter's LUID + its shared limit, PDH reads "GPU Adapter Memory(<luid>)\Shared
# Usage". ctypes only, nothing to install. Not Windows (Linux / RunPod) = None, and the meter hides itself.
_shared = {"tried": False, "query": None, "counter": None, "total": None, "lock": threading.Lock()}


def _dxgi_adapter(gpu_name):
    """(luid_high, luid_low, shared_total) of the NVIDIA adapter whose name matches the CUDA GPU, else None."""
    import ctypes
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [("a", ctypes.c_uint32), ("b", ctypes.c_uint16), ("c", ctypes.c_uint16), ("d", ctypes.c_ubyte * 8)]

    class DESC1(ctypes.Structure):
        _fields_ = [("Description", ctypes.c_wchar * 128), ("VendorId", ctypes.c_uint), ("DeviceId", ctypes.c_uint),
                    ("SubSysId", ctypes.c_uint), ("Revision", ctypes.c_uint), ("DedicatedVideoMemory", ctypes.c_size_t),
                    ("DedicatedSystemMemory", ctypes.c_size_t), ("SharedSystemMemory", ctypes.c_size_t),
                    ("LuidLow", wintypes.DWORD), ("LuidHigh", ctypes.c_long), ("Flags", ctypes.c_uint)]

    iid = GUID(0x770AAE78, 0xF26F, 0x4DBA, (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87))
    factory = ctypes.c_void_p()
    if ctypes.WinDLL("dxgi").CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) != 0:
        return None

    def method(obj, index, *argtypes):
        vtable = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        return ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *argtypes)(vtable[index])

    found, wanted = [], (gpu_name or "").strip().lower()
    try:
        enum = method(factory, 12, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p))   # IDXGIFactory1::EnumAdapters1
        i = 0
        while i < 16:
            adapter = ctypes.c_void_p()
            if enum(factory, i, ctypes.byref(adapter)) != 0:
                break
            try:
                desc = DESC1()
                if method(adapter, 10, ctypes.POINTER(DESC1))(adapter, ctypes.byref(desc)) == 0 and desc.VendorId == 0x10DE:
                    found.append((desc.Description.strip().lower(), desc.LuidHigh & 0xFFFFFFFF, desc.LuidLow,
                                  int(desc.SharedSystemMemory)))
            finally:
                method(adapter, 2)(adapter)   # Release
            i += 1
    finally:
        method(factory, 2)(factory)
    if not found:
        return None
    match = [f for f in found if wanted and (f[0] == wanted or wanted in f[0] or f[0] in wanted)] or found
    return match[0][1:]


def _shared_gpu():
    """(shared_used, shared_total) in bytes on Windows, else None. Opens the counter once, then ~1 ms a reading."""
    if os.name != "nt":
        return None
    import ctypes
    s = _shared
    with s["lock"]:
        if not s["tried"]:
            s["tried"] = True
            try:
                name = None
                nv = _load_nvml()
                if nv is not None:
                    name = nv.nvmlDeviceGetName(_handle)
                    name = name.decode() if isinstance(name, bytes) else name
                else:
                    tv = _torch_vram()
                    name = tv and tv["name"]
                adapter = _dxgi_adapter(name)
                if adapter is None:
                    raise RuntimeError("no NVIDIA adapter in DXGI")
                high, low, total = adapter
                pdh = ctypes.WinDLL("pdh")
                query, counter = ctypes.c_void_p(), ctypes.c_void_p()
                if pdh.PdhOpenQueryW(None, None, ctypes.byref(query)) != 0:
                    raise RuntimeError("PdhOpenQuery failed")
                path = "\\GPU Adapter Memory(luid_0x%08X_0x%08X_phys_0)\\Shared Usage" % (high, low)
                if pdh.PdhAddEnglishCounterW(query, path, None, ctypes.byref(counter)) != 0:
                    pdh.PdhCloseQuery(query)
                    raise RuntimeError("counter not found: " + path)
                s.update(query=query, counter=counter, total=total, pdh=pdh)
            except Exception as error:
                logging.info("[Muse System Meters] Shared GPU memory not available (%s); that meter is hidden.", error)
        if s["query"] is None:
            return None
        try:
            class VALUE(ctypes.Structure):
                _fields_ = [("CStatus", ctypes.c_uint32), ("pad", ctypes.c_uint32), ("large", ctypes.c_longlong)]
            pdh, value = s["pdh"], VALUE()
            if pdh.PdhCollectQueryData(s["query"]) != 0:
                return None
            if pdh.PdhGetFormattedCounterValue(s["counter"], 0x00000400, None, ctypes.byref(value)) != 0:   # PDH_FMT_LARGE
                return None
            return int(value.large), s["total"]
        except Exception:
            return None


def _pinned():
    """[2026-12-06] Andy: (pinned_used, pinned_cap) in bytes - the RAM ComfyUI has pinned for fast model loading.
    Windows counts pinned RAM as "Shared GPU memory", so Task Manager's shared figure is mostly this, not spill.
    The cap is ComfyUI's (40% of RAM on Windows) or the one set in the Unified / Muse Model Loader. None = pinning off
    or not readable."""
    try:
        import comfy.model_management as mm
        cap = getattr(mm, "MAX_PINNED_MEMORY", -1) or -1
        if cap <= 0:
            return None
        return max(0, int(getattr(mm, "TOTAL_PINNED_MEMORY", 0) or 0)), int(cap)
    except Exception:
        return None


def read():
    """One reading. Every field may be None when it can't be read on this machine."""
    out = {"cpu": None, "ram_used": None, "ram_total": None, "ram": None,
           "gpu": None, "vram_used": None, "vram_total": None, "vram": None,
           "temp": None, "power": None, "power_limit": None, "gpu_name": None, "nvml": False,
           "shared_used": None, "shared_total": None, "shared": None,
           "pinned_used": None, "pinned_cap": None, "pinned": None, "spill": None}
    if psutil is not None:
        try:
            out["cpu"] = psutil.cpu_percent(interval=None)
            vm = psutil.virtual_memory()
            out["ram_total"] = vm.total
            out["ram_used"] = vm.total - vm.available
            out["ram"] = vm.percent
        except Exception:
            pass
    nv = _load_nvml()
    if nv is not None:
        out["nvml"] = True
        for key, fn in (
            ("gpu", lambda: nv.nvmlDeviceGetUtilizationRates(_handle).gpu),
            ("temp", lambda: nv.nvmlDeviceGetTemperature(_handle, nv.NVML_TEMPERATURE_GPU)),
            ("power", lambda: nv.nvmlDeviceGetPowerUsage(_handle) / 1000.0),
            ("power_limit", lambda: nv.nvmlDeviceGetEnforcedPowerLimit(_handle) / 1000.0),
            ("gpu_name", lambda: nv.nvmlDeviceGetName(_handle)),
        ):
            try:
                value = fn()
                out[key] = value.decode() if isinstance(value, bytes) else value
            except Exception:
                pass
        try:
            mem = nv.nvmlDeviceGetMemoryInfo(_handle)
            out["vram_used"], out["vram_total"] = mem.used, mem.total
        except Exception:
            pass
    if out["vram_total"] is None:
        tv = _torch_vram()
        if tv:
            out["vram_used"], out["vram_total"] = tv["vram_used"], tv["vram_total"]
            out["gpu_name"] = out["gpu_name"] or tv["name"]
    if out["vram_total"]:
        out["vram"] = round(100.0 * out["vram_used"] / out["vram_total"], 1)
    sh = _shared_gpu()   # [2026-12-05] Rob
    if sh and sh[1]:
        out["shared_used"], out["shared_total"] = sh
        out["shared"] = round(100.0 * sh[0] / sh[1], 1)
    pn = _pinned()   # [2026-12-06] Andy: split Task Manager's shared figure into pinned (normal) + spill (slow)
    if pn:
        out["pinned_used"], out["pinned_cap"] = pn
        out["pinned"] = round(100.0 * pn[0] / pn[1], 1)
    if out["shared_used"] is not None:
        out["spill"] = max(0, out["shared_used"] - (out["pinned_used"] or 0))
    _note_peaks(out)
    return out


def _note_peaks(r):
    with _lock:
        if not _peaks:
            return
        for key in ("cpu", "ram", "ram_used", "gpu", "vram", "vram_used", "temp", "power", "shared", "shared_used",
                    "pinned", "pinned_used", "spill"):   # [2026-12-06] pinned + spill
            value = r.get(key)
            if value is not None and (_peaks.get(key) is None or value > _peaks[key]):
                _peaks[key] = value


def peaks():
    with _lock:
        return dict(_peaks)


def run_start():
    stop_sampler()
    sh = _shared_gpu()
    pn = _pinned()
    with _lock:
        _peaks.clear()
        _peaks.update({"started": time.time()})
        if sh:
            _peaks["shared_start"] = sh[0]
            _peaks["spill_start"] = max(0, sh[0] - (pn[0] if pn else 0))
        if pn:
            _peaks["pinned_cap"] = pn[1]
    stop = threading.Event()
    _sampler["stop"], _sampler["until"] = stop, time.time() + _MAX_RUN_S

    def loop():
        while not stop.is_set() and time.time() < _sampler["until"]:
            try:
                read()   # read() notes the peaks
            except Exception:
                pass
            stop.wait(1.0)

    thread = threading.Thread(target=loop, name="muse-system-meters", daemon=True)
    _sampler["thread"] = thread
    thread.start()


def stop_sampler():
    stop = _sampler.get("stop")
    if stop is not None:
        stop.set()
    _sampler["stop"] = None


def run_end():
    stop_sampler()
    try:
        read()
    except Exception:
        pass
    with _lock:
        if _peaks:
            _peaks["ended"] = time.time()
    return peaks()


def register(routes, web, prefix="/muse_meters"):
    @routes.get(prefix + "/sysmon")
    async def _sysmon(request):
        data = read()
        data["peak"] = peaks()
        data["sampling"] = _sampler.get("stop") is not None
        return web.json_response(data)

    @routes.post(prefix + "/sysmon/run_start")
    async def _sysmon_start(request):
        run_start()
        return web.json_response({"ok": True})

    @routes.post(prefix + "/sysmon/run_end")
    async def _sysmon_end(request):
        return web.json_response({"peak": run_end()})
