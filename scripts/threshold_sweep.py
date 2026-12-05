"""One-at-a-time parameter sweep around the baseline (sensitivity evidence only).

    python scripts/threshold_sweep.py [pack_folder]

Re-runs the existing detector (floodscope.sar.detect) and exposure functions with one
parameter changed at a time and writes outputs/threshold_sweep.csv. It does not open the
validation points and does not change the headline numbers or any other output.
"""
from __future__ import annotations

import sys
from dataclasses import replace
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from floodscope import config as cfg  # noqa: E402
from floodscope import exposure as ex  # noqa: E402
from floodscope.sar import detect, read_band  # noqa: E402

SWEEP = [
    ("strong_drop_db", [-2.5, -3.0, -3.5, -4.0]),   # applied to d_vv_strong and d_vh_strong
    ("lee_window_px", [3, 5, 7]),
    ("min_patch_px", [25, 50, 100]),
]


def variant(base: cfg.DetectionParams, name: str, value) -> cfg.DetectionParams:
    if name == "strong_drop_db":
        return replace(base, d_vv_strong=value, d_vh_strong=value)
    field = {"lee_window_px": "lee_window"}.get(name, name)
    return replace(base, **{field: value})


def main() -> None:
    pack = cfg.find_pack(sys.argv[1] if len(sys.argv) > 1 else None)
    _, grid = read_band(pack, "vv_pre")
    _, aoi_mask = ex.load_aoi(pack, grid)
    cropland, builtup, _ = ex.load_exposure_layers(pack)
    quiet = lambda *_a, **_k: None  # noqa: E731

    rows = []
    for name, values in SWEEP:
        for v in values:
            p = variant(cfg.DETECT, name, v)
            det = detect(pack, p, aoi_mask, quiet)
            _, pieces = ex.clip_roads(pack, ex.tier_polygons(det))
            b = ex.compute_metrics(det, aoi_mask, cropland, builtup, pieces, p).loc["baseline"]
            rows.append({"parameter": name, "value": str(v), "flooded_ha": round(float(b.flood_ha), 1),
                         "cropland_ha": round(float(b.cropland_ha), 1),
                         "drivable_km": round(float(b.drivable_km), 2)})
            print(rows[-1], flush=True)
    df = pd.DataFrame(rows)
    base = df[(df.parameter == "strong_drop_db") & (df.value == str(cfg.DETECT.d_vv_strong))].flooded_ha.iloc[0]
    df["delta_flooded_pct"] = ((df.flooded_ha / base - 1) * 100).round(1)
    out = cfg.ROOT / "outputs" / "threshold_sweep.csv"
    df.to_csv(out, index=False)
    print(f"baseline flooded_ha = {base}\nWrote {out}")


if __name__ == "__main__":
    main()
