"""Turn a ROS 2 recording of a Nav2 waypoint run into the small file <BagReplay> plays.

    python scripts/import-bag.py <run.mcap> <replay-id>     → public/replays/<id>.json
    needs: pip install numpy mcap mcap-ros2-support

Reads only the map, lidar scans, transforms, odometry, planned paths and Nav2's goal messages.
Camera topics are never opened. Times are seconds from the first goal; no dates are written.
"""
import base64
import json
import math
import sys
from pathlib import Path

import numpy as np
from mcap.reader import make_reader
from mcap_ros2.decoder import DecoderFactory

source, replay = Path(sys.argv[1]), sys.argv[2]
out = Path(__file__).resolve().parents[1] / f"public/replays/{replay}.json"
TOPICS = ["/map", "/scan", "/tf", "/tf_static", "/odom", "/plan", "/rosout"]
BEFORE, AFTER = 1.5, 2.0  # s kept around the route
SCAN_EVERY, BEAM_EVERY = 2, 2


def planar(q):
    t, r = q.translation, q.rotation
    return np.array([t.x, t.y, math.atan2(2 * (r.w * r.z + r.x * r.y), 1 - 2 * (r.y ** 2 + r.z ** 2))])


def compose(a, b):
    c, s = math.cos(a[2]), math.sin(a[2])
    return np.array([a[0] + c * b[0] - s * b[1], a[1] + s * b[0] + c * b[1], a[2] + b[2]])


corrections, odom, speeds, scans, plans, events, grid, lidar = [], [], [], [], [], [], None, None
with source.open("rb") as handle:
    for _, channel, message, d in make_reader(handle, decoder_factories=[DecoderFactory()]).iter_decoded_messages(topics=TOPICS):
        t, topic = message.log_time / 1e9, channel.topic
        if topic in ("/tf", "/tf_static"):
            for q in d.transforms:
                key = (q.header.frame_id, q.child_frame_id)
                stamp = q.header.stamp.sec + q.header.stamp.nanosec / 1e9
                if key == ("map", "odom"):
                    corrections.append((stamp, *planar(q.transform)))
                elif key == ("odom", "base_footprint"):
                    odom.append((stamp, *planar(q.transform)))
                elif key == ("base_link", "lidar_link"):
                    lidar = planar(q.transform)
        elif topic == "/odom":
            speeds.append((d.header.stamp.sec + d.header.stamp.nanosec / 1e9, d.twist.twist.linear.x))
        elif topic == "/scan":
            scans.append((d.header.stamp.sec + d.header.stamp.nanosec / 1e9, d.angle_min, d.angle_increment, np.array(d.ranges, dtype=float)))
        elif topic == "/plan":
            plans.append((t, np.array([[p.pose.position.x, p.pose.position.y] for p in d.poses])))
        elif topic == "/map":
            grid = d
        elif topic == "/rosout" and d.name == "bt_navigator" and "Goal succeeded" in d.msg:
            events.append(t)

start, end = plans[0][0], events[-1]
t0, t1 = start - BEFORE, end + AFTER
C, O, V = (np.array(sorted(x)) for x in (corrections, odom, speeds))
for a in (C, O):
    a[:, 3] = np.unwrap(a[:, 3])


def pose(t):
    """Map-frame pose of the axle: the latest map correction applied to interpolated odometry."""
    c = C[max(0, np.searchsorted(C[:, 0], t, "right") - 1), 1:]
    return compose(c, np.array([np.interp(t, O[:, 0], O[:, k]) for k in (1, 2, 3)]))


times = np.arange(t0, t1, 0.1)
track = np.array([pose(t) for t in times])
track[:, 2] = np.unwrap(track[:, 2])
speed = np.interp(times, V[:, 0], V[:, 1])
smooth = np.convolve(speed, np.ones(5) / 5, "same")

beams = len(scans[0][3])
kept, rows = [], []
for t, a0, da, ranges in scans[::SCAN_EVERY]:
    if not t0 <= t <= t1:
        continue
    q = np.full(beams, np.nan)
    q[: len(ranges)] = ranges[:beams]
    q = q[::BEAM_EVERY]
    q[~np.isfinite(q) | (q < 0.05) | (q > 5.08)] = 0  # one byte per beam, 2 cm steps, 0 = no return
    rows.append(np.round(q / 0.02).astype(np.uint8))
    kept.append(round(t - start, 2))

info = grid.info
cells = np.array(grid.data, dtype=np.int16).reshape(info.height, info.width)
kind = np.where(cells < 0, 0, np.where(cells >= 50, 2, 1)).astype(np.uint8)
used = np.argwhere(kind > 0)
(r0, c0), (r1, c1) = used.min(0), used.max(0) + 1
kind = kind[r0:r1, c0:c1]


def thin(path, step=0.06):
    keep = [path[0]]
    for p in path[1:-1]:
        if math.hypot(*(p - keep[-1])) >= step:
            keep.append(p)
    return np.array([*keep, path[-1]])


moving = np.abs(smooth) > 0.02
# From odometry speed: map corrections nudge the pose sideways, which would add to a path sum.
during = (V[:, 0] >= start) & (V[:, 0] <= end)
distance = float(np.trapezoid(np.abs(V[during, 1]), V[during, 0]))
b64 = lambda a: base64.b64encode(a.tobytes()).decode()
goals = [next(p for t, p in plans if t >= s - 0.2)[-1] for s in [start, *events[:-1]]]
result = dict(
    duration=round(t1 - start, 2), begin=round(t0 - start, 2), step=0.1,
    stats=dict(legs=len(events), distance=round(distance, 1), seconds=round(end - start, 1),
               median=round(float(np.median(smooth[moving])), 2), peak=round(float(smooth.max()), 2)),
    map=dict(w=int(kind.shape[1]), h=int(kind.shape[0]), res=round(info.resolution, 4),
             x=round(info.origin.position.x + c0 * info.resolution, 3), y=round(info.origin.position.y + r0 * info.resolution, 3), cells=b64(kind)),
    track=[[round(float(v), 3) for v in row] for row in track],
    speed=[round(float(v), 3) for v in smooth],
    scan=dict(times=kept, beams=len(rows[0]), angle=round(scans[0][1], 4), step=round(scans[0][2] * BEAM_EVERY, 6),
              offset=[round(float(v), 3) for v in lidar], data=b64(np.array(rows))),
    plans=[dict(t=round(t - start, 2), path=[[round(float(v), 2) for v in p] for p in thin(path)]) for t, path in plans if t0 <= t <= t1],
    goals=[dict(x=round(float(g[0]), 2), y=round(float(g[1]), 2), reached=round(e - start, 2)) for g, e in zip(goals, events)],
)
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(result, separators=(",", ":")) + "\n", encoding="utf-8")
print(f"{out.name}: {out.stat().st_size / 1e6:.2f} MB", result["stats"], f"{len(kept)} scans, {len(result['plans'])} plans, map {kind.shape}")
