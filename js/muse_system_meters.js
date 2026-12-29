import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const METERS = [
  ["cpu", "CPU", "#2dd4bf"],
  ["ram", "RAM", "#a78bfa"],
  ["gpu", "GPU", "#38bdf8"],
  ["vram", "VRAM", "#e879f9"],
  ["pinned", "Pinned", "#34d399"],
  ["shared", "Shared", "#fb923c"],
  ["temp", "Temp", "#fbbf24"],
];
const POLL_MS = 1500;
const VRAM_WARN = 95, TEMP_WARN = 83, RAM_WARN = 95;
const SHARED_SPILL = 1024 ** 3;

const gb = (bytes) => (bytes == null ? "?" : (bytes / 1024 ** 3).toFixed(1));

function injectStyle() {
  if (document.getElementById("muse-sysmon-style")) return;
  const style = document.createElement("style");
  style.id = "muse-sysmon-style";
  style.textContent = `
  .muse-sm {display:inline-flex;align-items:center;gap:4px;flex:none;margin-right:6px;position:relative;}
  .muse-sm[hidden] {display:none;}
  .muse-sm-tg {width:22px;height:28px;box-sizing:border-box;border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(8,10,20,.55);
    color:rgba(226,232,240,.8);font:700 14px/1 ui-monospace,Consolas,monospace;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;}
  .muse-sm-tg:hover {border-color:rgba(255,255,255,.45);color:#fff;}
  .muse-sm-tg[data-open] {border-color:#7cc4ff;color:#7cc4ff;}
  .muse-sm-tg[hidden] {display:none;}
  .muse-sm-more {position:absolute;top:calc(100% + 4px);right:0;z-index:60;display:flex;gap:4px;padding:5px;border-radius:8px;
    background:#14151a;border:1px solid rgba(255,255,255,.14);box-shadow:0 6px 18px rgba(0,0,0,.45);}
  .muse-sm-more[hidden] {display:none;}
  .muse-sm-more .muse-sm-m, .muse-sm-m.muse-sm-wide {width:96px;}
  .muse-sm-m {position:relative;width:74px;height:28px;box-sizing:border-box;border-radius:6px;overflow:hidden;
    background:rgba(8,10,20,.55);border:1px solid rgba(255,255,255,.12);font-family:ui-monospace,Consolas,monospace;cursor:default;user-select:none;}
  .muse-sm-m[hidden] {display:none;}
  .muse-sm-fill {position:absolute;left:0;top:0;bottom:0;width:0;background:var(--c);opacity:.38;transition:width .6s ease;}
  .muse-sm-m::before {content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--c);z-index:1;}
  .muse-sm-peak {position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#fff;opacity:.85;display:none;z-index:1;}
  .muse-sm-val {position:absolute;right:5px;top:1px;font:700 12px/1.2 ui-monospace,Consolas,monospace;color:#f1f5f9;z-index:2;}
  .muse-sm-lab {position:absolute;left:8px;bottom:1px;white-space:nowrap;font:600 10px/1.2 ui-monospace,Consolas,monospace;color:rgba(226,232,240,.78);z-index:2;}
  .muse-sm-m[data-warn] {border-color:#ef4444;}
  .muse-sm-m[data-warn] .muse-sm-fill {background:#ef4444;opacity:.55;}
  .muse-sm-m[data-warn]::before {background:#ef4444;}
  .muse-sm-m[data-amber] {border-color:#f59e0b;}
  .muse-sm-m[data-amber] .muse-sm-fill {background:#f59e0b;opacity:.55;}
  .muse-sm[data-running] .muse-sm-m[data-warn] {animation:muse-sm-pulse 1s ease-in-out infinite;}
  @keyframes muse-sm-pulse {50% {box-shadow:0 0 0 2px rgba(239,68,68,.55);}}
  .muse-sm-m[data-click] {cursor:pointer;}
  .muse-sm-m[data-click]:hover {border-color:rgba(232,121,249,.8);}
  .muse-sm-m[data-flash] .muse-sm-lab::after {content:" · " attr(data-flash);color:#fde68a;}
  .muse-sm-clock {display:inline-flex;align-items:center;gap:8px;flex:none;height:28px;box-sizing:border-box;margin-left:4px;padding:0 10px;
    white-space:nowrap;background:rgba(8,10,20,.55);border:1.5px solid rgba(255,255,255,.18);border-radius:8px;cursor:default;user-select:none;}
  .muse-sm-clock b {font:700 20px/1.1 ui-monospace,Consolas,monospace;color:#7dd3fc;letter-spacing:.02em;}
  .muse-sm-clock small {font:600 11px ui-monospace,monospace;color:#8f9bb5;}
  .muse-sm-clock small::before {content:"● ";}
  .muse-sm-clock[data-state=running] {border-color:#22c55e;} .muse-sm-clock[data-state=running] small {color:#4ade80;}
  .muse-sm-clock[data-state=done] small {color:#7dd3fc;}
  .muse-sm-clock[data-state=failed] small, .muse-sm-clock[data-state=stopped] small {color:#f87171;}
  @media (max-width:1720px) {.muse-sm-clock .muse-sm-cpk {display:none;}}
  @media (max-width:1650px) {.muse-sm-clock .muse-sm-cword {display:none;}}
  `;
  document.head.append(style);
}

function buildSysMeters({ api, prefix, onPeak, onReport }) {
  injectStyle();
  const root = document.createElement("span");
  root.className = "muse-sm";
  root.hidden = true;
  const meters = {};
  for (const [key, label, colour] of METERS) {
    const m = document.createElement("span");
    m.className = "muse-sm-m";
    m.style.setProperty("--c", colour);
    const fill = document.createElement("span"); fill.className = "muse-sm-fill";
    const peak = document.createElement("span"); peak.className = "muse-sm-peak";
    const val = document.createElement("span"); val.className = "muse-sm-val"; val.textContent = "–";
    const lab = document.createElement("span"); lab.className = "muse-sm-lab"; lab.textContent = label;
    m.append(fill, peak, val, lab);
    if (key === "pinned" || key === "shared") m.classList.add("muse-sm-wide");
    root.append(m);
    meters[key] = { m, fill, peak, val, lab };
  }
  for (const ev of ["pointerdown", "mousedown", "click", "dblclick"]) root.addEventListener(ev, (e) => e.stopPropagation());

  let last = null, running = false, timer = null, busy = false;
  let lastPeak = null;

  const onScreen = () => root.isConnected && document.visibilityState === "visible" && (root.parentElement || root).getClientRects().length > 0;

  function flash(key, text) {
    const m = meters[key].m;
    m.dataset.flash = text;
    meters[key].lab.dataset.flash = text;
    clearTimeout(m._flashT);
    m._flashT = setTimeout(() => { delete m.dataset.flash; }, 2500);
  }

  meters.vram.m.addEventListener("click", async () => {
    if (running) { flash("vram", "busy"); return; }
    try {
      const q = await (await api.fetchApi("/queue")).json();
      if ((q.queue_running || []).length || (q.queue_pending || []).length) { flash("vram", "busy"); return; }
      await api.fetchApi("/free", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unload_models: true, free_memory: true }) });
      flash("vram", "freed");
      setTimeout(poll, 1200);
    } catch (error) { console.warn("[Muse System Meters] Free VRAM failed", error); flash("vram", "failed"); }
  });

  function paint(d) {
    const set = (key, pct, text, tip, warn) => {
      const x = meters[key];
      x.m.hidden = pct == null;
      if (pct == null) return;
      x.fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
      x.val.textContent = text;
      x.m.title = tip;
      x.m.toggleAttribute("data-warn", !!warn);
    };
    const pk = d.peak || {};
    set("cpu", d.cpu, `${Math.round(d.cpu)}%`, `CPU ${Math.round(d.cpu)}%` + (pk.cpu != null ? `\nPeak this run: ${Math.round(pk.cpu)}%` : ""));
    set("ram", d.ram, `${Math.round(d.ram)}%`,
      `RAM ${gb(d.ram_used)} / ${gb(d.ram_total)} GB (${Math.round(d.ram)}%)` + (pk.ram_used != null ? `\nPeak this run: ${gb(pk.ram_used)} GB` : ""),
      d.ram >= RAM_WARN);
    set("gpu", d.gpu, `${Math.round(d.gpu)}%`,
      `${d.gpu_name || "GPU"}\nBusy ${Math.round(d.gpu)}%` + (d.power != null ? `\nPower ${Math.round(d.power)} W` + (d.power_limit ? ` of ${Math.round(d.power_limit)} W` : "") : ""));
    const freeHint = running ? "" : "\nClick to free VRAM (unloads the models; they load again on the next run)";
    set("vram", d.vram, `${Math.round(d.vram)}%`,
      `VRAM ${gb(d.vram_used)} / ${gb(d.vram_total)} GB (${Math.round(d.vram)}%)` +
      (pk.vram_used != null ? `\nPeak ${running ? "this run" : "last run"}: ${gb(pk.vram_used)} GB (white mark)` : "") + freeHint,
      d.vram >= VRAM_WARN);
    meters.vram.m.toggleAttribute("data-click", !running);
    const runWord = running ? "this run" : "last run";
    set("pinned", d.pinned_used != null && d.pinned_cap ? d.pinned : null, gb(d.pinned_used),
      `Pinned RAM ${gb(d.pinned_used)} / ${gb(d.pinned_cap)} GB
System RAM ComfyUI keeps pinned so models move to the GPU quickly. This is normal.
Task Manager counts it as "Shared GPU memory".
The limit is ComfyUI's (40% of RAM on Windows) or the pinned memory setting in the Unified / Muse Model Loader.` +
      (pk.pinned_used != null ? `\nPeak ${runWord}: ${gb(pk.pinned_used)} GB (white mark)` : ""));
    const hasPin = d.pinned_used != null;
    const spillNow = d.spill != null ? d.spill : d.shared_used;
    const spillStart = hasPin ? pk.spill_start : pk.shared_start;
    const rise = running && spillNow != null && spillStart != null ? spillNow - spillStart : null;
    const amber = rise != null && rise > SHARED_SPILL;
    const spillPk = hasPin ? pk.spill : pk.shared_used;
    set("shared", d.shared_total && spillNow != null ? 100 * spillNow / d.shared_total : null, gb(spillNow),
      (hasPin
        ? `Spill ${gb(spillNow)} GB: system RAM the GPU is using beyond the pinned RAM
Task Manager "Shared GPU memory" ${gb(d.shared_used)} GB = pinned ${gb(d.pinned_used)} GB + spill ${gb(spillNow)} GB`
        : `Shared GPU memory ${gb(d.shared_used)} / ${gb(d.shared_total)} GB, as in Task Manager
(pinned RAM can't be read here, so this includes it)`) +
      (spillPk != null ? `\nPeak ${runWord}: ${gb(spillPk)} GB (white mark)` : "") +
      (amber ? `\nUp ${gb(rise)} GB since the run started: VRAM ran short and the GPU is borrowing system RAM, which is slower` : "") +
      `\nAmber when it climbs over 1 GB during a render`);
    meters.shared.m.toggleAttribute("data-amber", amber);
    set("temp", d.temp, `${Math.round(d.temp)}°C`,
      `GPU temperature ${Math.round(d.temp)}°C` + (pk.temp != null ? `\nPeak this run: ${Math.round(pk.temp)}°C` : "") +
      `\nRed from ${TEMP_WARN}°C`, d.temp >= TEMP_WARN);
    const spillPct = d.shared_total && spillPk != null ? 100 * spillPk / d.shared_total : null;
    for (const [key, v] of [["vram", pk.vram], ["ram", pk.ram], ["pinned", pk.pinned], ["shared", spillPct]]) {
      meters[key].peak.style.display = v != null ? "block" : "none";
      if (v != null) meters[key].peak.style.left = Math.min(100, v) + "%";
    }
    root.toggleAttribute("data-running", running);
    root.hidden = false;
  }

  async function poll() {
    if (busy || !onScreen()) return;
    busy = true;
    try {
      const res = await api.fetchApi(prefix + "/sysmon");
      if (!res.ok) return;
      last = await res.json();
      paint(last);
    } catch {   }
    finally { busy = false; }
  }

  timer = setInterval(poll, POLL_MS);
  setTimeout(poll, 300);

  return {
    el: root,
    isRunning: () => running,
    markRunning(on) { running = !!on; poll(); },
    async runStart(info) {
      running = true; lastPeak = null;
      try { await api.fetchApi(prefix + "/sysmon/run_start", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ info: info || {} }) }); } catch {   }
      poll();
    },
    async runEnd(status, error) {
      running = false;
      try {
        const res = await api.fetchApi(prefix + "/sysmon/run_end", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: status || null, error: error || null }) });
        if (res.ok) lastPeak = (await res.json()).peak || null;
      } catch { lastPeak = null; }
      poll();
      onPeak?.(this.peakText());
      onReport?.(lastPeak?.report || null);
      return lastPeak;
    },
    peakText() {
      return lastPeak && lastPeak.vram_used != null ? `peak ${gb(lastPeak.vram_used)} GB` : "";
    },
    async supportPeaks() {
      let pk = lastPeak, now = last;
      try {
        const res = await api.fetchApi(prefix + "/sysmon");
        if (res.ok) { now = await res.json(); pk = now.peak && Object.keys(now.peak).length ? now.peak : pk; }
      } catch {   }
      if (!now && !pk) return null;
      const out = {};
      if (now?.gpu_name) out["GPU"] = `${now.gpu_name}, ${gb(now.vram_total)} GB VRAM`;
      if (now?.ram_total) out["System RAM"] = `${gb(now.ram_total)} GB`;
      if (pk && pk.vram_used != null) out["Peak VRAM (last run)"] = `${gb(pk.vram_used)} GB (${Math.round(pk.vram)}%)`;
      if (pk && pk.ram_used != null) out["Peak RAM (last run)"] = `${gb(pk.ram_used)} GB (${Math.round(pk.ram)}%)`;
      if (pk && pk.pinned_used != null) out["Peak pinned RAM (last run, normal)"] =
        `${gb(pk.pinned_used)} GB` + (pk.pinned_cap ? ` of ${gb(pk.pinned_cap)} GB allowed` : "");
      if (pk && pk.spill != null) out["Peak spill into system RAM (last run)"] =
        `${gb(pk.spill)} GB` + (pk.spill_start != null ? ` (${gb(pk.spill_start)} GB at the start)` : "");
      if (pk && pk.shared_used != null) out["Peak shared GPU memory, Task Manager (last run)"] =
        `${gb(pk.shared_used)} GB` + (pk.pinned_used != null ? " (pinned + spill)" : "") +
        (pk.shared_start != null ? ` (${gb(pk.shared_start)} GB at the start)` : "");
      if (pk && pk.temp != null) out["Peak GPU temp (last run)"] = `${Math.round(pk.temp)}°C`;
      if (pk && pk.power != null) out["Peak GPU power (last run)"] = `${Math.round(pk.power)} W`;
      if (now && !now.nvml) out["GPU readings"] = "nvidia-ml-py not installed (VRAM from torch only)";
      return out;
    },
  };
}


const fmtElapsed = (s) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};

function buildClock(meters) {
  const box = document.createElement("span"); box.className = "muse-sm-clock"; box.dataset.state = "ready"; box.hidden = true;
  const time = document.createElement("b"), label = document.createElement("small");
  const word = document.createElement("span"), pk = document.createElement("span");
  word.className = "muse-sm-cword"; pk.className = "muse-sm-cpk";
  label.append(word, pk);
  box.append(time, label);
  box.style.display = "none";
  let state = "ready", promptId = null, zero = 0, elapsed = 0, asking = false, again = false;

  const draw = () => {
    if (state === "running") elapsed = (performance.now() - zero) / 1000;
    time.textContent = fmtElapsed(elapsed);
    const peak = state !== "running" && state !== "ready" ? meters.peakText() : "";
    word.textContent = state;
    pk.textContent = peak ? " · " + peak : "";
    box.dataset.state = state;
    box.title = state === "ready" ? "Render clock: starts by itself with the next render"
      : state === "running" ? "This render has been going for " + fmtElapsed(elapsed)
      : `Last render: ${state} after ${fmtElapsed(elapsed)}` + (peak ? `, ${peak} of VRAM` : "");
  };

  async function ask() {
    if (asking) { again = true; return; }
    asking = true;
    try {
      const res = await api.fetchApi("/muse_meters/clock");
      if (!res.ok) return;
      const d = await res.json();
      const fresh = d.state === "running" && (state !== "running" || d.prompt_id !== promptId);
      const over = state === "running" && d.state !== "running";
      state = d.state; promptId = d.prompt_id; elapsed = d.elapsed; zero = performance.now() - d.elapsed * 1000;
      box.hidden = false; box.style.display = "";
      draw();
      if (fresh && !meters.isRunning()) { if (d.elapsed < 3) meters.runStart(); else meters.markRunning(true); }
      if (over) { if (meters.isRunning()) await meters.runEnd(); draw(); }
    } catch {   }
    finally { asking = false; if (again) { again = false; ask(); } }
  }

  setInterval(() => { if (state === "running") draw(); }, 250);
  setInterval(() => { if (document.visibilityState === "visible") ask(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") ask(); });
  for (const ev of ["status", "reconnected", "execution_start", "execution_success", "execution_error", "execution_interrupted"]) api.addEventListener(ev, ask);
  ask();
  return { el: box, draw };
}


app.registerExtension({
  name: "MuseCollective.SystemMeters",
  async setup() {
    const meters = buildSysMeters({ api, prefix: "/muse_meters" });
    meters.el.classList.add("muse-sm-topbar");
    const clock = buildClock(meters);
    meters.el.append(clock.el);
    const managerGroup = (bar) => [...bar.children].find((c) => c !== meters.el && c.classList.contains("comfyui-button-group")
      && /\bManager\b/.test(c.textContent || ""));
    const place = () => {
      const group = app.menu?.settingsGroup?.element;
      if (!group || !group.isConnected) return false;
      const mgr = managerGroup(group.parentElement);
      const target = mgr || group;
      if (meters.el.nextElementSibling !== target) target.before(meters.el);
      return !!mgr;
    };
    let tries = 0;
    place();
    const t = setInterval(() => { if (place() || ++tries > 60) clearInterval(t); }, 250);
    api.addEventListener("execution_start", () => { if (!meters.isRunning()) meters.runStart(); });
    const end = async () => { if (meters.isRunning()) { await meters.runEnd(); clock.draw(); } };
    for (const ev of ["execution_success", "execution_error", "execution_interrupted"]) api.addEventListener(ev, end);
    api.addEventListener("executing", (e) => { if (e?.detail == null) end(); });
  },
});
