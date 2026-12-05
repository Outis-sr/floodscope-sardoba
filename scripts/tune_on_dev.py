"""Evidence for the detection thresholds, using ONLY the 10 development points
and label-free scene statistics. The 36 validation points are never opened here.

    python scripts/tune_on_dev.py

Writes outputs/dev_tuning_evidence.csv and prints the separation margins.
"""
from __future__ import annotations

import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from skimage.filters import threshold_otsu

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from floodscope import config as cfg  # noqa: E402
from floodscope.sar import lee_filter_db, read_band  # noqa: E402


def main() -> None:
    pack = cfg.find_pack(sys.argv[1] if len(sys.argv) > 1 else None)
    p = cfg.DETECT
    raw = {k: read_band(pack, k) for k in ("vv_pre", "vv_post", "vh_pre", "vh_post")}
    grid = raw["vv_pre"][1]
    perm = read_band(pack, "perm_water")[0] == 1
    dev = gpd.read_file(pack / cfg.FILES["dev"])

    rows = []
    for win in (3, 5, 7):
        f = {k: lee_filter_db(a, win, p.lee_enl) for k, (a, _) in raw.items()}
        d_vv, d_vh = f["vv_post"] - f["vv_pre"], f["vh_post"] - f["vh_pre"]
        land = ~perm
        otsu = {"otsu_d_vv": threshold_otsu(d_vv[land]), "otsu_vv_post": threshold_otsu(f["vv_post"][land]),
                "otsu_vh_post": threshold_otsu(f["vh_post"][land])}
        for _, pt in dev.iterrows():
            r, c = grid.rowcol(pt.geometry.x, pt.geometry.y)
            rows.append({"lee_window": win, "point_id": pt.point_id, "label": pt.label,
                         "vv_pre": f["vv_pre"][r, c], "vv_post": f["vv_post"][r, c], "d_vv": d_vv[r, c],
                         "vh_pre": f["vh_pre"][r, c], "vh_post": f["vh_post"][r, c], "d_vh": d_vh[r, c], **otsu})
    df = pd.DataFrame(rows).round(2)
    out = cfg.ROOT / "outputs" / "dev_tuning_evidence.csv"
    out.parent.mkdir(exist_ok=True)
    df.to_csv(out, index=False)

    d = df[df.lee_window == p.lee_window]
    print(d.drop(columns=["lee_window"]).to_string(index=False))
    fl, nf = d[d.label == "flooded"], d[d.label == "non_flooded"]
    print(f"\nLee window {p.lee_window}: flooded dVV {fl.d_vv.min():.2f}..{fl.d_vv.max():.2f} dB, "
          f"non-flooded dVV {nf.d_vv.min():.2f}..{nf.d_vv.max():.2f} dB")
    detected = fl[fl.d_vv < p.d_vv_strong]
    print(f"Chosen dVV < {p.d_vv_strong} dB: catches {len(detected)}/{len(fl)} flooded dev points, "
          f"{(nf.d_vv < p.d_vv_strong).sum()}/{len(nf)} non-flooded. Nearest non-flooded point is "
          f"{nf.d_vv.min() - p.d_vv_strong:.2f} dB above the threshold.")
    print(f"Detected flooded dev points have VV post {detected.vv_post.max():.2f} dB or darker "
          f"(open-water limit {p.vv_post_open_water} dB); non-flooded are {nf.vv_post.min():.2f} dB or brighter.")
    print("Flooded dev point(s) with no SAR decrease (expected misses of any change-detection rule): "
          + (", ".join(fl[fl.d_vv >= p.d_vv_strong].point_id) or "none"))
    print(f"Wrote {out}")


if __name__ == "__main__":
    main()
