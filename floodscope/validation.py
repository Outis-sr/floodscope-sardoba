"""Diagnostic sample check on the 36 validation points.

No-tuning rule: this module only READS the frozen flood map at the validation
points. Nothing computed here feeds back into detection parameters.
"""
from __future__ import annotations

from pathlib import Path

import geopandas as gpd
import pandas as pd

from .config import FILES
from .sar import T_HIGH, T_LOW, T_MEDIUM, TIER_NAME, Detection

CATEGORIES = [
    "correctly_detected_flooding", "false_positive", "missed_flooding",
    "correctly_non_flooded", "uncertain_case",
]


def categorise(ref: str, model_flooded: bool) -> str:
    # A point is 'uncertain_case' ONLY when the reference label is uncertain.
    if ref == "uncertain":
        return "uncertain_case"
    if ref == "flooded":
        return "correctly_detected_flooding" if model_flooded else "missed_flooding"
    if ref == "non_flooded":
        return "false_positive" if model_flooded else "correctly_non_flooded"
    raise ValueError(f"unexpected reference label: {ref}")


def _explain(cat: str, r: dict, th: dict) -> str:
    """Physically motivated HYPOTHESIS for each outcome (not a confirmed cause)."""
    dvv, dvh, vv1 = r["d_vv_db"], r["d_vh_db"], r["vv_post_db"]
    sig = f"dVV {dvv:+.1f} dB, dVH {dvh:+.1f} dB, VV post {vv1:.1f} dB"
    if cat == "correctly_detected_flooding":
        t_vv, t_vh = th["d_vv_strong_db"], th["d_vh_strong_db"]
        vv_drop, vh_drop = dvv < t_vv, dvh < t_vh
        if r["map_tier"] == "high" and vv_drop and vh_drop:
            return f"{sig}: clear dual-pol drop to a dark surface, consistent with specular open water."
        if vv_drop and vh_drop:
            return (f"{sig}: both polarisations dropped by more than {abs(t_vv):.0f} dB, but the surface is "
                    "only moderately dark; medium tier.")
        which = "VV" if vv_drop else "VH"
        other = "VH" if vv_drop else "VV"
        return (f"{sig}: only {which} dropped by more than {abs(t_vv):.0f} dB ({other} change is smaller) on a "
                f"dark surface; medium tier, weaker evidence than a dual-pol drop.")
    if cat == "correctly_non_flooded":
        return f"{sig}: no qualifying backscatter decrease; surface stayed land-like."
    if cat == "missed_flooding":
        if r["permanent_water"]:
            return f"{sig}: inside permanent-water mask, excluded by rule."
        if dvv > -1 and dvh > -1:
            return (f"{sig}: no backscatter drop on 5 May. Hypotheses: water receded or infiltrated after the "
                    "4 May optical reference (1-day gap); or emergent crop / wind-roughened shallow water "
                    "keeps backscatter high (double-bounce / roughness).")
        if r["map_tier"] == "uncertain":
            return (f"{sig}: decrease present but below baseline evidence; mapped in the 'uncertain' tier "
                    "(caught by the liberal mode). Likely shallow or partly vegetated water.")
        return (f"{sig}: partial decrease that did not reach the thresholds or was removed by the 0.5 ha "
                "minimum patch size; likely mixed pixel at a flood margin or narrow water body.")
    if cat == "false_positive":
        return (f"{sig}: map shows flooding where the 4 May optical reference does not. Hypotheses: water "
                "spread between 4 May (S2) and 5 May (S1); flood-irrigated or freshly smoothed wet field; "
                "or optical reference affected by thin cloud/shadow.")
    return (f"{sig}: reference itself is uncertain (S2 evidence ambiguous); reported, not scored. "
            f"Map says {'flooded' if r['model_output'] == 'flooded' else 'non_flooded'} "
            f"(tier: {r['map_tier']}).")


def run_validation(pack: Path, det: Detection, key: str = "val",
                   label_col: str = "suggested_label") -> pd.DataFrame:
    pts = gpd.read_file(pack / FILES[key])
    rows = []
    for _, pt in pts.iterrows():
        row, col = det.grid.rowcol(pt.geometry.x, pt.geometry.y)
        tier = int(det.tier[row, col])
        flooded = tier in (T_HIGH, T_MEDIUM)
        rec = {
            "point_id": pt["point_id"],
            "suggested_label": pt[label_col],
            "model_output": "flooded" if flooded else "non_flooded",
            "category": categorise(pt[label_col], flooded),
            "map_tier": TIER_NAME[tier],
            "confidence": {T_HIGH: "high", T_MEDIUM: "medium", T_LOW: "uncertain"}.get(tier, "n/a"),
            "permanent_water": bool(det.perm_water[row, col]),
            "vv_pre_db": round(float(det.vv_pre[row, col]), 2),
            "vv_post_db": round(float(det.vv_post[row, col]), 2),
            "d_vv_db": round(float(det.d_vv[row, col]), 2),
            "vh_pre_db": round(float(det.vh_pre[row, col]), 2),
            "vh_post_db": round(float(det.vh_post[row, col]), 2),
            "d_vh_db": round(float(det.d_vh[row, col]), 2),
            "stratum": pt.get("stratum", ""),
            "worldcover_class": int(pt.get("worldcover_class", 0) or 0),
            "s2_pre_mndwi": pt.get("s2_pre_mndwi"),
            "s2_post_mndwi": pt.get("s2_post_mndwi"),
            "lon": round(float(pt["lon"]), 6),
            "lat": round(float(pt["lat"]), 6),
        }
        rec["notes"] = _explain(rec["category"], rec, det.thresholds)
        rows.append(rec)
    return pd.DataFrame(rows)


def category_counts(df: pd.DataFrame) -> dict:
    counts = {c: int((df["category"] == c).sum()) for c in CATEGORIES}
    assert sum(counts.values()) == len(df), "categories must be mutually exclusive and complete"
    return counts
