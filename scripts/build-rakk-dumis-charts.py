"""Build the chart data for the Rakk and DUM-I(S) V2 pages from exports kept in _archive/chart-src/.

    python scripts/build-rakk-dumis-charts.py

rakk-gustsim-alpha.json   GustSim batch (rev F, 12 m/s); pitching moments are from Rakk_RevF_CFD.md
rakk-openvsp.json         OpenVSP/VSPAERO summary; perf rows are V, CL, CDi, CD, L/D, W, min
rakk-section-cp.json      pressure along one wing and canard section, cut from the 6 degree GustSim run
dumis-v2-*.csv            RoboWorkbench payload_reach and cycle analyses of dumis-v2-analysis.urdf
"""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "_archive/chart-src"


def write(name, **spec):
    out = ROOT / f"src/data/charts/{name}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(spec, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print("wrote", name)


# ── Rakk ────────────────────────────────────────────────────────────────────
runs = {int(a): v for a, v in json.loads((SRC / "rakk-gustsim-alpha.json").read_text())["runs"].items()}
alpha = sorted(runs)
gust = {round(runs[a]["cl"], 3): round(runs[a]["cd"], 4) for a in alpha}
vsp = {round(p[1], 3): round(p[3], 4) for p in json.loads((SRC / "rakk-openvsp.json").read_text())["perf"]}
cls = sorted({*gust, *vsp})
print([(a, round(runs[a]["cl"], 3), round(runs[a]["cd"], 4), round(runs[a]["cl"] / runs[a]["cd"], 1)) for a in alpha])
write("rakk/drag-polar", type="line", title="Drag against lift", source="GustSim CFD",
      summary="Drag coefficient against lift coefficient. GustSim gives more drag than the earlier OpenVSP estimate at every lift.",
      x=dict(label="Lift coefficient", digits=3, min=0.15, max=0.8), y=dict(label="Drag coefficient", digits=4, min=0, max=0.11),
      panels=[dict(x=cls, series=[dict(name="GustSim", y=[gust.get(c) for c in cls], points=True),
                                  dict(name="OpenVSP estimate", y=[vsp.get(c) for c in cls], points=True)])])
write("rakk/pitching-moment", type="line", title="Pitching moment", source="GustSim CFD",
      summary="Pitching moment about the center of gravity against angle of attack. It falls steadily from +0.038 to -0.130, so the aircraft pitches back toward trim.",
      x=dict(label="Angle of attack", unit="°", digits=0, ticks=[0, 3, 6, 9]), y=dict(label="Moment coefficient", digits=3, min=-0.15, max=0.05),
      panels=[dict(x=[0, 3, 6, 9], series=[dict(name="GustSim", y=[0.038, 0.001, -0.058, -0.130], points=True)])])
cp = json.loads((SRC / "rakk-section-cp.json").read_text())
r = lambda v: [None if q is None else round(-q, 2) for q in v]
write("rakk/section-pressure", type="line", title="Suction along the chord at 6°", source="GustSim CFD",
      summary="Negative pressure coefficient along the chord of the canard and the wing, 160 mm from the centerline. Suction peaks near the front of the upper surfaces, higher on the canard.",
      x=dict(label="Position along the chord", digits=2, min=0, max=1), y=dict(label="Suction (−Cp)", digits=2, min=-1.05, max=1.25),
      panels=[dict(title=k, x=[round(q, 2) for q in cp[k]["x"]], series=[dict(name="Upper surface", y=r(cp[k]["up"])), dict(name="Lower surface", y=r(cp[k]["lo"]))]) for k in ("Canard", "Wing")])

# ── DUM-I(S) V2 ─────────────────────────────────────────────────────────────
rows = [q for q in csv.DictReader((SRC / "dumis-v2-payload-reach.csv").open()) if float(q["reach_low [mm]"]) > 380]
write("dumis-v2/payload-reach", type="line", title="Payload against reach", source="RoboWorkbench",
      summary="The most the arm can hold at each horizontal reach, with every motor inside its continuous rating. It drops from about 11 kg at 0.4 m to 1 kg at 1.2 m and crosses the 5 lb target near 1 m.",
      x=dict(label="Horizontal reach", unit="mm", digits=0), y=dict(label="Payload", unit="kg", digits=1, min=0, max=12),
      limits=[dict(y=2.268, label="5 lb target")],
      panels=[dict(x=[round((float(q["reach_low [mm]"]) + float(q["reach_high [mm]"])) / 2) for q in rows],
                   series=[dict(name="Payload", y=[round(float(q["payload_capacity [kg]"]), 2) for q in rows])])])
move = {q["joint"]: float(q["peak_abs"]) for q in csv.DictReader((SRC / "dumis-v2-move.csv").open(encoding="utf-8"))}
joints = [("J1 base", "base_yaw", 4.6), ("J2 shoulder", "shoulder_pitch", 54), ("J3 elbow", "elbow_pitch", 30),
          ("J4 roll", "forearm_roll", 7.5), ("J5 wrist", "wrist_pitch", 7.38), ("J6 flange", "flange_roll", 2.05)]
write("dumis-v2/joint-torque", type="bar", title="Peak torque carrying 5 lb out to 3 ft", source="RoboWorkbench",
      summary="Peak torque at each joint during a 3 second move against the motor's continuous rating. Every joint stays inside its rating; the shoulder uses 51 of 54 newton meters.",
      x=dict(label="Joint"), y=dict(label="Torque", unit="N·m", digits=1, min=0),
      panels=[dict(x=[j[0] for j in joints], series=[dict(name="Peak in the move", y=[round(move[j[1]], 2) for j in joints]),
                                                    dict(name="Continuous rating", y=[j[2] for j in joints])])])
