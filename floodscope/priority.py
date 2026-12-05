"""Explainable multi-criteria priority inspection engine.

The pilot area is screened on a 1 km grid. Each cell gets four normalised
sub-scores and one transparent weighted sum:

    score = 0.35 * ROAD + 0.30 * CROPLAND + 0.25 * SETTLEMENT + 0.10 * AUDIT

    ROAD        class-weighted km of road clipped inside the baseline flood map
    CROPLAND    hectares of flooded cropland (WorldCover class 40)
    SETTLEMENT  hectares of built-up land (class 50) inside or within 200 m of the flood
    AUDIT       hectares mapped only in the low-evidence 'uncertain' tier

Norm(x) = min(1, x / P95 of non-zero cells). The best cells are picked with a
2 km non-maximum suppression so the list covers different places. Three extra
'audit' locations are reserved for high-impact UNCERTAIN zones, where a field
check has the highest information value.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from scipy import ndimage as ndi

from .config import POST_DATE, PRE_DATE, DetectionParams, PriorityParams
from .sar import CONN8, T_HIGH, T_LOW, Detection


def _norm(x: np.ndarray) -> np.ndarray:
    nz = x[x > 0]
    if nz.size == 0:
        return np.zeros_like(x, dtype=float)
    return np.minimum(1.0, x / np.percentile(nz, 95))


def _road_bits(pieces, grid, cell_px, ncols, pp: PriorityParams) -> pd.DataFrame:
    """Cut clipped road pieces into <=50 m bits and assign each to a grid cell."""
    if len(pieces) == 0:
        return pd.DataFrame(columns=["cell", "km", "w", "highway", "name", "ref", "is_drivable",
                                     "confidence", "x", "y"])
    parts = pieces.explode(index_parts=False).reset_index(drop=True)
    geoms = shapely.segmentize(parts.geometry.values, 50.0)
    coords, idx = shapely.get_coordinates(geoms, return_index=True)
    same = idx[1:] == idx[:-1]
    a, b, src = coords[:-1][same], coords[1:][same], idx[:-1][same]
    mid = (a + b) / 2.0
    length_km = np.hypot(*(b - a).T) / 1000.0
    col = ((mid[:, 0] - grid.transform.c) / grid.transform.a).astype(int)
    row = ((mid[:, 1] - grid.transform.f) / grid.transform.e).astype(int)
    df = pd.DataFrame({
        "cell": (row // cell_px) * ncols + (col // cell_px),
        "km": length_km, "x": mid[:, 0], "y": mid[:, 1],
        "highway": parts["highway"].values[src], "name": parts["name"].values[src],
        "ref": parts["ref"].values[src], "is_drivable": parts["is_drivable"].values[src],
        "confidence": parts["confidence"].values[src],
    })
    df["w"] = df["highway"].map(pp.road_weight)
    return df


def _snap_centroid(mask_rc: np.ndarray) -> tuple[float, float]:
    """Row/col of the pixel in the set that is closest to the set centroid."""
    c = mask_rc.mean(axis=0)
    return tuple(mask_rc[np.argmin(((mask_rc - c) ** 2).sum(axis=1))])


def build_priority(det: Detection, aoi_mask: np.ndarray, cropland: np.ndarray,
                   builtup: np.ndarray, pieces, dp: DetectionParams,
                   pp: PriorityParams) -> tuple[pd.DataFrame, pd.DataFrame]:
    grid = det.grid
    ha = grid.px_area_ha
    px = abs(grid.transform.a)
    cell_px = int(round(pp.cell_m / px))
    H, W = grid.shape
    nrows, ncols = -(-H // cell_px), -(-W // cell_px)
    n = nrows * ncols
    rr, cc = np.indices((H, W))
    cell_id = (rr // cell_px) * ncols + (cc // cell_px)

    def per_cell(mask):
        return np.bincount(cell_id[mask], minlength=n).astype(float)

    flood = det.flood & aoi_mask
    high = (det.tier == T_HIGH) & aoi_mask
    low = (det.tier == T_LOW) & aoi_mask

    flood_crop = flood & cropland
    near_flood = ndi.distance_transform_edt(~flood, sampling=px) <= dp.settlement_buffer_m
    settle = builtup & near_flood & aoi_mask
    near_low = ndi.distance_transform_edt(~low, sampling=px) <= dp.settlement_buffer_m
    settle_low = builtup & near_low & aoi_mask & ~settle

    # contiguous flooded-cropland blocks (8-connected)
    lab, _ = ndi.label(flood_crop, structure=CONN8)
    block_px = np.bincount(lab.ravel())
    block_px[0] = 0
    cell_block = np.zeros(n)
    np.maximum.at(cell_block, cell_id[flood_crop], block_px[lab[flood_crop]])

    bits = _road_bits(pieces, grid, cell_px, ncols, pp)
    base_bits = bits[bits["confidence"].isin(["high", "medium"])]
    low_bits = bits[bits["confidence"] == "uncertain"]

    def road_sum(b, weighted=True):
        v = (b["km"] * b["w"]) if weighted else b["km"]
        return np.bincount(b["cell"].astype(int), weights=v, minlength=n) if len(b) else np.zeros(n)

    cells = pd.DataFrame({
        "flood_ha": per_cell(flood) * ha,
        "high_ha": per_cell(high) * ha,
        "crop_ha": per_cell(flood_crop) * ha,
        "block_ha": cell_block * ha,
        "settle_ha": per_cell(settle) * ha,
        "low_ha": per_cell(low) * ha,
        "settle_low_ha": per_cell(settle_low) * ha,
        "road_w_km": road_sum(base_bits),
        "road_km": road_sum(base_bits, weighted=False),
        "drivable_km": road_sum(base_bits[base_bits["is_drivable"]], weighted=False),
        "low_road_w_km": road_sum(low_bits),
    })
    cells["s_road"] = _norm(cells["road_w_km"].values)
    cells["s_crop"] = _norm(cells["crop_ha"].values)
    cells["s_settle"] = _norm(cells["settle_ha"].values)
    cells["s_audit"] = _norm(cells["low_ha"].values)
    cells["score"] = (pp.w_road * cells["s_road"] + pp.w_crop * cells["s_crop"]
                      + pp.w_settlement * cells["s_settle"] + pp.w_audit * cells["s_audit"])
    cells["audit_score"] = (0.5 * _norm(cells["low_ha"].values)
                            + 0.3 * _norm(cells["low_road_w_km"].values)
                            + 0.2 * _norm(cells["settle_low_ha"].values))
    cells["crow"], cells["ccol"] = np.divmod(np.arange(n), ncols)

    def pick(order, k, taken):
        out = []
        for cid in order:
            if len(out) == k:
                break
            r, c = cells.at[cid, "crow"], cells.at[cid, "ccol"]
            if all(np.hypot(r - cells.at[t, "crow"], c - cells.at[t, "ccol"]) * pp.cell_m
                   >= pp.min_spacing_m for t in taken + out):
                out.append(cid)
        return out

    ranked = pick(cells[cells["score"] > 0].sort_values("score", ascending=False).index, pp.n_ranked, [])
    audits = pick(cells[cells["audit_score"] > 0].sort_values("audit_score", ascending=False).index,
                  pp.n_audit, ranked)

    to_wgs = Transformer.from_crs(grid.crs, "EPSG:4326", always_xy=True)
    rows = []
    for kind, ids in (("ranked", ranked), ("audit", audits)):
        for cid in ids:
            c = cells.loc[cid]
            in_cell = cell_id == cid
            cb = base_bits[base_bits["cell"] == cid]
            lb = low_bits[low_bits["cell"] == cid]
            contrib = {"road": pp.w_road * c.s_road, "cropland": pp.w_crop * c.s_crop,
                       "settlement_edge": pp.w_settlement * c.s_settle}
            if kind == "audit":
                contrib = {"road": float(lb["km"].mul(lb["w"]).sum()) if len(lb) else 0.0,
                           "cropland": float((low & cropland & in_cell).sum()) * ha / 100.0,
                           "settlement_edge": c.settle_low_ha / 10.0}
            total = sum(contrib.values()) or 1.0
            dom = max(contrib, key=contrib.get)
            asset = dom if contrib[dom] / total >= 0.5 else "mixed"

            # representative coordinate: on the dominant asset, never an empty cell centre
            use_bits = lb if kind == "audit" else cb
            x = y = None
            if dom == "road" and len(use_bits):
                best = use_bits.sort_values(["w", "km"], ascending=False).iloc[0]
                x, y = best.x, best.y
            else:
                zone = low if kind == "audit" else flood
                sets = {"cropland": zone & cropland & in_cell,
                        "settlement_edge": (settle_low if kind == "audit" else settle) & in_cell}
                m = sets.get(dom)
                if m is None or not m.any():
                    m = zone & in_cell
                r_, c_ = _snap_centroid(np.argwhere(m))
                x, y = grid.xy(r_, c_)
            lon, lat = to_wgs.transform(x, y)

            reasons = []
            src = lb if kind == "audit" else cb
            if len(src):
                by = src.groupby("highway")["km"].sum().sort_values(ascending=False)
                top = max(by.index, key=lambda h: (pp.road_weight(h), by[h]))
                names = [str(v) for v in pd.concat([src.loc[src.highway == top, "ref"],
                                                    src.loc[src.highway == top, "name"]]).dropna().unique()
                         if str(v) not in ("", "None", "nan")][:2]
                label = f"{top} road" + (f" ({', '.join(names)})" if names else "")
                reasons.append(f"{by[top]:.2f} km of {label} inside the mapped "
                               f"{'uncertain zone' if kind == 'audit' else 'flood footprint'}"
                               + (f"; {by.sum():.2f} km all classes" if len(by) > 1 else ""))
            if kind == "ranked":
                if c.crop_ha >= 1:
                    reasons.append(f"{c.crop_ha:.0f} ha flooded cropland in this 1 km cell (largest "
                                   f"contiguous flooded block touching it: {c.block_ha:.0f} ha)")
                if c.settle_ha >= 0.1:
                    reasons.append(f"{c.settle_ha:.1f} ha built-up land inside or within "
                                   f"{dp.settlement_buffer_m:.0f} m of the flood margin")
                share_high = c.high_ha / c.flood_ha if c.flood_ha else 0.0
                conf = "high" if share_high >= 0.7 else "medium"
                notes = (f"{100 * share_high:.0f}% of flooded pixels here are high-confidence (dual-pol drop to "
                         f"open-water-dark).")
            else:
                reasons.insert(0, f"{c.low_ha:.0f} ha with weak or single-polarisation SAR evidence "
                                  "(not counted in flood totals)")
                if c.settle_low_ha >= 0.1:
                    reasons.append(f"{c.settle_low_ha:.1f} ha built-up land within "
                                   f"{dp.settlement_buffer_m:.0f} m of the uncertain zone")
                conf = "uncertain"
                notes = ("High-impact uncertain zone: a field or optical check here settles whether assets "
                         "are exposed. Possible wet soil, shallow or vegetated water.")
            notes += (f" S1A post {POST_DATE} vs pre {PRE_DATE}. Potentially exposed only, not confirmed "
                      "damage or closure; roads indicative (OSM postdates event).")
            rows.append({
                "kind": kind, "lat": round(lat, 6), "lon": round(lon, 6), "asset_type": asset,
                "priority_reason": "; ".join(reasons), "confidence": conf, "notes": notes,
                "priority_score": round(float(c.audit_score if kind == "audit" else c.score), 3),
                "score_road": round(float(c.s_road), 3), "score_cropland": round(float(c.s_crop), 3),
                "score_settlement": round(float(c.s_settle), 3), "score_audit": round(float(c.s_audit), 3),
                "exposed_drivable_km": round(float(c.drivable_km), 3),
                "exposed_all_roads_km": round(float(c.road_km), 3),
                "flooded_cropland_ha": round(float(c.crop_ha), 1),
                "contiguous_block_ha": round(float(c.block_ha), 1),
                "builtup_near_flood_ha": round(float(c.settle_ha), 2),
                "uncertain_tier_ha": round(float(c.low_ha), 1),
                "x_utm42n": round(float(x), 1), "y_utm42n": round(float(y), 1),
            })
    out = pd.DataFrame(rows)
    out.insert(0, "priority_rank", np.arange(1, len(out) + 1))
    out.insert(0, "location_id", [f"FL-{i:03d}" for i in out["priority_rank"]])
    lead = ["location_id", "lat", "lon", "asset_type", "priority_rank", "priority_reason",
            "confidence", "notes"]
    out = out[lead + [c for c in out.columns if c not in lead]]
    return out, cells


def field_pack(priority: pd.DataFrame) -> dict:
    """GeoJSON task list for field teams using Galileo HAS / OSNMA receivers.

    Uzbekistan is outside the EGNOS footprint, so ground checks should rely on
    Galileo services. This export defines WHAT to record; the authentication
    itself happens in the inspector's OSNMA-capable receiver, not in this repo.
    """
    feats = []
    for _, r in priority.iterrows():
        feats.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [r.lon, r.lat]},
            "properties": {
                "task_id": r.location_id, "priority_rank": int(r.priority_rank),
                "asset_type": r.asset_type, "map_confidence": r.confidence,
                "what_to_check": r.priority_reason,
                "target_lat": r.lat, "target_lon": r.lon, "target_crs": "EPSG:4326",
                "arrival_tolerance_m": 30,
                "observation": {  # filled in on site
                    "water_present": None, "water_depth_cm": None, "asset_passable_or_usable": None,
                    "photo_ids": [], "observed_utc": None, "inspector": None, "comment": None,
                },
                "gnss": {  # filled by the receiver / app
                    "constellation": "Galileo", "service": "HAS (E6-B or NTRIP) preferred, Open Service fallback",
                    "has_corrections_applied": None, "horizontal_accuracy_m": None,
                    "osnma_status": None,  # AUTHENTICATED | NOT_AUTHENTICATED | UNAVAILABLE
                    "osnma_authenticated_fix_utc": None, "measured_lat": None, "measured_lon": None,
                },
            },
        })
    return {
        "type": "FeatureCollection", "name": "galileo_field_verification_pack",
        "schema_version": "1.0",
        "description": ("Field verification tasks for the Sardoba flood map. Record a Galileo OSNMA-"
                        "authenticated, HAS-corrected position with every photo so observations are "
                        "spoofing-resistant and decimetre-accurate. EGNOS does not cover Uzbekistan."),
        "features": feats,
    }
