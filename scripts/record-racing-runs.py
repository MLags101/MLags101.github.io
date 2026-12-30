"""Record the AE 8803 racing policies driving in PyBullet, for <RacingSim> to play back.

    python -B scripts/record-racing-runs.py <path to the Remy project>     → public/sims/remy/runs.json
    needs: pip install numpy pybullet gymnasium

Only the rover's path is saved. The policies stay in the Remy project and are not published.
Courses come from the training generator (seeds 0-199, no sensor noise), plus the fixed course.
"""
import json
import sys
from multiprocessing import Pool
from pathlib import Path

REMY = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
OUT = Path(__file__).resolve().parents[1] / "public/sims/remy/runs.json"
COURSES, EVERY = 200, 2  # keep every 2nd step of the 50 Hz environment
SCALE = (1000, 1000, 1000, 50, 50)  # x, y in mm; heading in mrad; wheel angles in 1/50 rad


def record(job):
    remy, kind, seeds = job
    for p in ("rl", "ros2_ws/src/remy_sim", "ros2_ws/src/remy_model"):
        sys.path.insert(0, str(remy / p))
    import numpy as np
    from deploy.policy_io import NumpyPolicy
    from policy_env import RoverPolicyEnv

    env = RoverPolicyEnv(random_tracks=kind == "random", randomize=False)
    policy = NumpyPolicy(str(remy / "rl/deploy" / ("policy_random.npz" if kind == "random" else "policy.npz")))
    runs = []
    for seed in seeds:
        obs, info = env.reset(seed=seed)
        gates = [[round(float(g[k]), 3) for k in ("x", "y", "yaw")] for g in env.base._tracker.track["gates"]]
        rows, wheels = [[0.0] * 5], np.zeros(2)
        passed = []  # sample at which each gate was passed
        while True:
            obs, _, done, cut, info = env.step(policy(obs))
            state = env.base.dynamics_state()
            wheels = wheels + np.array(state[15:17], float) * 0.02
            rows.append([*map(float, info["position_m"][:2]), float(info["roll_pitch_yaw_rad"][2]), *wheels])
            while len(passed) < info["gates_passed"]:
                passed.append(len(rows) - 1)
            if done or cut:
                break
        path = np.array(rows)
        path[:, 2] = np.unwrap(path[:, 2])
        keep = list(range(0, len(path), EVERY))
        if keep[-1] != len(path) - 1:
            keep.append(len(path) - 1)
        ints = np.rint(path[keep] * SCALE).astype(int)
        runs.append({
            "kind": kind, "seed": seed, "gates": gates, "outcome": info["outcome"], "time": round(float(info["elapsed_s"]), 2),
            "passed": [round(p * 0.02, 2) for p in passed],
            "path": np.diff(ints, axis=0, prepend=np.zeros((1, 5), int)).ravel().tolist(),
        })
    return runs


if __name__ == "__main__":
    jobs = [(REMY, "random", list(range(i, COURSES, 5))) for i in range(5)] + [(REMY, "fixed", [0])]
    with Pool(6) as pool:
        runs = sum(pool.map(record, jobs, chunksize=1), [])
    runs.sort(key=lambda r: (r["kind"], r["seed"]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"dt": 0.02 * EVERY, "scale": SCALE, "runs": runs}, separators=(",", ":")))
    done = sum(r["outcome"] == "finish" for r in runs)
    print(f"{len(runs)} runs, {done} finished, {OUT.stat().st_size / 1e6:.2f} MB")
