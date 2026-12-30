"""Build the Salamander chart data (src/data/charts/salamander/) from the project's own files.

    python scripts/build-salamander-charts.py <path to the Salamander project>

Flight logs are read from git (branch main) so the project's working tree isn't touched.
Needs numpy and scipy. Margins are copied from Code/docs/CONTROLLER_DESIGN.md §4.1.
"""
import csv
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy import signal

repo = Path(sys.argv[1])
out = Path(__file__).resolve().parents[1] / "src/data/charts/salamander"
out.mkdir(parents=True, exist_ok=True)
LAWS = ["LQI", "PID", "Cascade", "Lead-lag"]


def write(name, spec):
    (out / f"{name}.json").write_text(json.dumps(spec, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print("wrote", name)


def r(values, digits=2):
    return [None if v is None or not np.isfinite(v) else round(float(v), digits) for v in values]


# ── modeled step response ──────────────────────────────────────────────────
rows = list(csv.DictReader((repo / "Code/tmp/controller_slide_data/roll_step.csv").open()))
command = float(rows[0]["Command"])
write("step-response", dict(
    type="line", title="Roll step response", source="Model",
    summary=f"Modeled roll response to an {command:.1f}° step command. Cascade is fastest; lead-lag overshoots most.",
    x=dict(label="Time", unit="s", digits=2), y=dict(label="Roll", unit="°", digits=1),
    panels=[dict(x=r([float(q["seconds"]) for q in rows]), series=[
        dict(name="Command", y=r([command] * len(rows)), reference=True),
        *[dict(name=n, y=r([float(q[k]) for q in rows])) for n, k in zip(LAWS, ("LQI", "PID", "Cascade", "LeadLag"))]])]))

# ── phase margins, roll: nominal and the worst of the plant corners ──────────
write("margins", dict(
    type="bar", title="Roll phase margin", source="Model",
    summary="Roll phase margin for each law, nominal and at the worst plant corner. The rules were 45° nominal and 30° worst case; cascade misses both.",
    x=dict(label="Law"), y=dict(label="Phase margin", unit="°", digits=1, min=0, max=52),
    limits=[dict(y=30, label="30° worst-case rule"), dict(y=45, label="45° nominal rule")],
    panels=[dict(x=LAWS, series=[dict(name="Nominal", y=[45.1, 46.1, 38.1, 45.0]),
                                 dict(name="Worst case", y=[35.1, 37.9, 27.5, 38.7])])]))


# ── 100 Hz onboard logs, October 28 ─────────────────────────────────────────
def onboard(stamp):
    name = f"Logs/salamander-log-2026-10-28T{stamp}.csv"
    text = subprocess.run(["git", "-C", str(repo), "show", f"main:{name}"], capture_output=True, check=True).stdout.decode("utf-8")
    lines = [l for l in text.splitlines() if not l.startswith("#")]
    head = next(csv.reader(lines[:1]))
    data = np.array([[float(v) if v not in ("", "nan") else np.nan for v in q] for q in csv.reader(lines[1:])])
    log = {k: data[:, i] for i, k in enumerate(head)}
    keep = (log["state"] == 1) & (log["t_s"] < 91.0)  # the 2.4.3 flight ends in a crash at 91.45 s
    return {k: v[keep] for k, v in log.items()}


flights = [("2.4.0", "Position hold", "03-56-22-805Z"), ("2.4.0", "Stabilize", "03-57-50-633Z"),
           ("2.4.1", "Position hold", "04-40-29-689Z"), ("2.4.1", "Stabilize", "04-42-55-079Z"),
           ("2.4.2", "Position hold", "05-15-18-920Z"), ("2.4.3", "Position hold", "05-37-28-392Z")]
logs = {(fw, mode): onboard(stamp) for fw, mode, stamp in flights}
rms = lambda v: float(np.sqrt(np.nanmean(v ** 2)))
hold = [fw for fw, mode, _ in flights if mode == "Position hold"]
errors = {fw: (rms(logs[fw, "Position hold"]["roll_deg"] - logs[fw, "Position hold"]["roll_sp_deg"]),
               rms(logs[fw, "Position hold"]["pitch_deg"] - logs[fw, "Position hold"]["pitch_sp_deg"])) for fw in hold}
print("tracking error", {k: tuple(round(x, 2) for x in v) for k, v in errors.items()})
write("tracking-error", dict(
    type="bar", title="Tracking error by firmware version", source="Flight data",
    summary=f"RMS angle error in position hold for each firmware version. Roll fell from {errors['2.4.0'][0]:.1f}° to {errors['2.4.3'][0]:.1f}°.",
    x=dict(label="Firmware"), y=dict(label="RMS error", unit="°", digits=2, min=0),
    panels=[dict(x=hold, series=[dict(name="Roll", y=r([errors[f][0] for f in hold])),
                                 dict(name="Pitch", y=r([errors[f][1] for f in hold]))])]))


def window(log, seconds=10):
    """The last full `seconds` of the flight, at 50 Hz."""
    t = log["t_s"]
    k = (t >= t[-1] - seconds)
    t, sp, y = t[k][::2], log["roll_sp_deg"][k][::2], log["roll_deg"][k][::2]
    return r(t - t[0]), r(sp), r(y)


panels = []
for fw in ("2.4.0", "2.4.3"):
    t, sp, y = window(logs[fw, "Position hold"])
    panels.append(dict(title=f"Firmware {fw}", x=t, series=[dict(name="Setpoint", y=sp, reference=True), dict(name="Measured", y=y)]))
write("roll-tracking", dict(
    type="line", title="Roll in position hold", source="Flight data",
    summary="Ten seconds of roll angle against its setpoint, first and last firmware. The fast ripple in 2.4.0 is gone in 2.4.3.",
    x=dict(label="Time", unit="s", digits=2), y=dict(label="Roll", unit="°", digits=1, min=-20, max=10, ticks=[-20, -10, 0, 10]),
    panels=panels))

series, freq = [], None
for fw in ("2.4.0", "2.4.3"):
    x = logs[fw, "Position hold"]["roll_rate_dps"]
    freq, p = signal.welch(x - np.nanmean(x), 100, nperseg=256)
    share = p[(freq > 30) & (freq < 40)].sum() / p.sum()
    print(fw, "peak", round(freq[np.argmax(p)], 1), "Hz; 30-40 Hz share", round(share, 2), "; roll-rate RMS", round(float(np.std(x)), 1))
    series.append(dict(name=f"Firmware {fw}", y=r(np.sqrt(p))))
write("frame-mode", dict(
    type="line", title="Roll-rate spectrum", source="Flight data",
    summary="Roll-rate noise by frequency. Firmware 2.4.0 has a sharp peak near 35 Hz from the frame flexing; in 2.4.3 it is nearly gone.",
    x=dict(label="Frequency", unit="Hz", digits=1, min=0, max=50), y=dict(label="Roll rate", unit="°/s/√Hz", digits=1, min=0),
    panels=[dict(x=r(freq, 2), series=series)]))

# ── one flight per law, December 4 ───────────────────────────────────────────
tilt = []
for name in ("lqi", "pid", "cascade", "leadlag"):
    q = [l.strip().split(",") for l in (repo / f"Logs/salamander-{name}.csv").open(encoding="utf-8") if not l.startswith("#")]
    v = np.array([[float(x) for x in row[2:]] for row in q if row[1] == "radio"])
    v = v[(v[:, 0] == 1) & (v[:, 1] == 0) & (v[:, 2] == 0) & (v[:, 11] >= 0.5)]  # armed, Stabilize, flying throttle
    a = np.degrees(np.arccos(np.cos(np.radians(v[:, 3])) * np.cos(np.radians(v[:, 4]))))
    tilt.append(rms(a))
    print(name, len(a), "samples, RMS tilt", round(tilt[-1], 2))
write("tilt-by-law", dict(
    type="bar", title="RMS tilt, one flight per law", source="Flight data",
    summary="Tilt from level in one flight per law. Stick inputs differed between flights, so this describes the flights and doesn't rank the controllers.",
    x=dict(label="Law"), y=dict(label="RMS tilt from level", unit="°", digits=1, min=0),
    panels=[dict(x=LAWS, series=[dict(name="RMS tilt", y=r(tilt))])]))
