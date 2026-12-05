"""Export display-only layers for the browser dashboard.

Everything here is for VIEWING. Rasters are warped to Web Mercator (EPSG:3857)
only so a web map can draw them; no area or length is ever computed from these
files. All numbers come from the EPSG:32642 analysis in exposure.py.
"""
from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.warp import Resampling, calculate_default_transform, reproject

from . import config as cfg
from .sar import T_HIGH, T_LOW, T_MEDIUM, Detection

COLORS = {  # RGBA
    "high": (0, 229, 255, 215), "medium": (41, 121, 255, 200), "low": (255, 193, 7, 190),
    "perm": (20, 40, 110, 200), "crop": (190, 255, 60, 200), "built": (255, 64, 160, 230),
}


class Warper:
    def __init__(self, det: Detection):
        g = det.grid
        h, w = g.shape
        left, top = g.transform.c, g.transform.f
        right, bottom = left + w * g.transform.a, top + h * g.transform.e
        self.src_t, self.src_crs = g.transform, g.crs
        self.dst_t, self.w, self.h = calculate_default_transform(g.crs, "EPSG:3857", w, h, left, bottom, right, top)
        x0, y1 = self.dst_t.c, self.dst_t.f
        x1, y0 = x0 + self.w * self.dst_t.a, y1 + self.h * self.dst_t.e
        tr = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
        (wl, n), (el, s) = tr.transform(x0, y1), tr.transform(x1, y0)
        # MapLibre image source: top-left, top-right, bottom-right, bottom-left
        self.corners = [[wl, n], [el, n], [el, s], [wl, s]]

    def warp(self, arr: np.ndarray, resampling) -> np.ndarray:
        # No nodata arguments on purpose: declaring 0 as nodata makes GDAL shift
        # genuine zeros (= "not flooded") to 1. Outside the source stays 0.
        dst = np.zeros((self.h, self.w), dtype=arr.dtype)
        reproject(arr, dst, src_transform=self.src_t, src_crs=self.src_crs, dst_transform=self.dst_t,
                  dst_crs="EPSG:3857", resampling=resampling)
        return dst


def _stretch(db: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return (np.clip((np.nan_to_num(db, nan=lo) - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)


def _mask_png(path: Path, mask: np.ndarray, rgba) -> None:
    img = np.zeros(mask.shape + (4,), dtype=np.uint8)
    img[mask] = rgba
    Image.fromarray(img, "RGBA").save(path, optimize=True)


def _geojson(gdf: gpd.GeoDataFrame, grid_deg: float = 1e-6) -> dict:
    g = gdf.to_crs(4326)
    g["geometry"] = shapely.set_precision(g.geometry.values, grid_deg)
    return json.loads(g[~g.geometry.is_empty].to_json(drop_id=True))


def _chaikin(coords, closed: bool, min_turn_deg: float = 12.0) -> np.ndarray:
    """One Chaikin corner-cutting pass. Open lines keep their end points (shared junctions stay put);
    nearly straight vertices are kept as they are, so smoothing does not double the vertex count."""
    p = np.asarray(coords, dtype=float)[:, :2]
    if closed:
        v = p[:-1]
        prev, nxt = np.roll(v, 1, axis=0), np.roll(v, -1, axis=0)
    else:
        if len(p) < 3:
            return p
        v, prev, nxt = p[1:-1], p[:-2], p[2:]
    d1, d2 = v - prev, nxt - v
    cross = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    dot = (d1 * d2).sum(axis=1)
    sharp = np.abs(np.degrees(np.arctan2(cross, dot))) >= min_turn_deg
    a = np.where(sharp[:, None], 0.75 * v + 0.25 * prev, v)
    b = 0.75 * v + 0.25 * nxt
    n = len(v)
    out = np.empty((2 * n, 2))
    out[0::2], out[1::2] = a, b
    keep = np.ones(2 * n, dtype=bool)
    keep[1::2] = sharp
    out = out[keep]
    if closed:
        return np.vstack([out, out[:1]])
    return np.vstack([p[:1], out, p[-1:]])


def _encode(polys, tr, scale: int = 1_000_000) -> str:
    """Polygons -> compact JSON: [[ring, ...], ...]; ring = [x0, y0, dx1, dy1, ...] as integers (degrees * scale)."""
    out = []
    for poly in polys:
        rings = []
        for ring in (poly.exterior, *poly.interiors):
            xy = np.asarray(ring.coords)[:, :2]
            lon, lat = tr.transform(xy[:, 0], xy[:, 1])
            q = np.rint(np.column_stack([lon, lat]) * scale).astype(np.int64)
            d = np.vstack([q[:1], np.diff(q, axis=0)])
            d = d[np.r_[True, np.any(d[1:] != 0, axis=1)]]
            if len(d) >= 4:
                rings.append("[" + ",".join(map(str, d.ravel().tolist())) + "]")
        if rings:
            out.append("[" + ",".join(rings) + "]")
    return "[" + ",".join(out) + "]"


def _tier_vectors(det: Detection, tol_m: float = 7.5, min_low_ha: float = 0.0, log=None) -> tuple[dict, dict]:
    """Flood tiers as smooth EPSG:4326 polygons for DISPLAY (never used for any number).

    1. polygonize the tier raster in the analysis grid (4-connected, so the tiers form a clean coverage);
    2. simplify the whole coverage at once (shared borders move together: no overlap, no gap);
    3. take the border network, smooth every border once (Chaikin) with junctions pinned, and rebuild
       the faces from it, so neighbouring tiers still share exactly the same border after smoothing;
    4. dissolve the faces per tier. Outlines are drawn from the same polygons, so they coincide too.
    Returns ({tier: encoded polygons}, stats).
    """
    from collections import Counter
    from rasterio.features import shapes
    from shapely.geometry import LineString, shape
    g = det.grid
    tier = np.asarray(det.tier).astype(np.uint8)
    names = {int(T_HIGH): "high", int(T_MEDIUM): "medium", int(T_LOW): "low"}
    m = np.isin(tier, list(names))
    geoms, vals = [], []
    for geom, v in shapes(tier, mask=m, transform=g.transform, connectivity=4):
        poly = shape(geom)
        if int(v) == int(T_LOW) and poly.area < min_low_ha * 1e4:
            continue
        geoms.append(poly)
        vals.append(int(v))
    vals = np.asarray(vals)
    simp = shapely.get_parts(shapely.coverage_simplify(np.asarray(geoms, dtype=object), tol_m))
    if len(simp) != len(vals):  # should not happen; fall back to the unsimplified coverage
        simp = np.asarray(geoms, dtype=object)

    lines = shapely.get_parts(shapely.line_merge(shapely.unary_union(shapely.boundary(simp))))
    ends = Counter()
    for ln in lines:
        c = ln.coords
        ends[c[0]] += 1
        ends[c[-1]] += 1
    smooth = []
    for ln in lines:
        c = ln.coords
        free_ring = ln.is_closed and ends[c[0]] == 2
        smooth.append(LineString(_chaikin(c, free_ring)))
    faces = shapely.get_parts(shapely.polygonize([shapely.unary_union(smooth)]))
    tree = shapely.STRtree(simp)
    fi, si = tree.query(shapely.point_on_surface(faces), predicate="within")
    ft = np.zeros(len(faces), dtype=int)
    ft[fi] = vals[si]

    tr = Transformer.from_crs(g.crs, "EPSG:4326", always_xy=True)
    enc, stats = {}, {"faces": int((ft > 0).sum())}
    for v, n in names.items():
        sel = faces[ft == v]
        polys = [x for x in shapely.get_parts(shapely.unary_union(sel)) if x.geom_type == "Polygon"] if len(sel) else []
        enc[n] = _encode(polys, tr)
        stats[n] = len(polys)
    return enc, stats


def _connect(exp: gpd.GeoDataFrame, max_gap_m: float, ways: dict) -> tuple[list, dict]:
    """Connectors across gaps under `max_gap_m` between pieces of the same road, plus, for every row of `exp`,
    the length in metres of the connected stretch it belongs to. Display only."""
    from shapely.geometry import LineString, Point
    from shapely.ops import substring
    parent, plen, pid, node = [], [], {}, {}

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i, geom in zip(exp.index, exp.geometry):
        for pi, part in enumerate(shapely.get_parts(geom)):
            if part.geom_type != "LineString" or part.is_empty:
                continue
            k = len(parent)
            parent.append(k)
            plen.append(float(part.length))
            pid[(i, pi)] = k
            c = part.coords
            for e in (c[0], c[-1]):
                key = (round(e[0], 1), round(e[1], 1))
                if key in node:
                    union(k, node[key])
                else:
                    node[key] = k
    rows, extra = [], []
    key = "osm_id" if "osm_id" in exp.columns else "highway"
    for gk, grp in exp.groupby(key):
        ends = []
        for i, geom in zip(grp.index, grp.geometry):
            for pi, part in enumerate(shapely.get_parts(geom)):
                if part.geom_type != "LineString" or part.is_empty:
                    continue
                c = part.coords
                ends.append((c[0][:2], i, pi))
                ends.append((c[-1][:2], i, pi))
        used = set()
        for a in range(len(ends)):  # ends that already touch another piece are connected: leave them alone
            for b in range(a + 1, len(ends)):
                if abs(ends[a][0][0] - ends[b][0][0]) < 0.01 and abs(ends[a][0][1] - ends[b][0][1]) < 0.01:
                    used.update((a, b))
                    union(pid[(ends[a][1], ends[a][2])], pid[(ends[b][1], ends[b][2])])
        for a in range(len(ends)):
            if a in used:
                continue
            best, bd = None, max_gap_m
            for b in range(a + 1, len(ends)):
                if b in used or (ends[a][1], ends[a][2]) == (ends[b][1], ends[b][2]):
                    continue
                d = float(np.hypot(ends[a][0][0] - ends[b][0][0], ends[a][0][1] - ends[b][0][1]))
                if 0.01 < d <= bd:
                    best, bd = b, d
            if best is None:
                continue
            used.update((a, best))
            conn = LineString([ends[a][0], ends[best][0]])
            pa, pb = Point(ends[a][0]), Point(ends[best][0])
            for way in ways.get(gk, ()):  # follow the mapped road across the gap instead of cutting the corner
                if way.distance(pa) < 1.0 and way.distance(pb) < 1.0:
                    d1, d2 = way.project(pa), way.project(pb)
                    seg = substring(way, min(d1, d2), max(d1, d2))
                    if seg.geom_type == "LineString" and 0 < seg.length <= 1.5 * max_gap_m:
                        conn = seg
                    break
            ka, kb = pid[(ends[a][1], ends[a][2])], pid[(ends[best][1], ends[best][2])]
            union(ka, kb)
            extra.append((ka, float(conn.length)))
            ra = exp.loc[ends[a][1]]
            rows.append({"highway": ra["highway"], "name": ra["name"], "ref": ra["ref"], "is_drivable": ra["is_drivable"],
                         "confidence": ra["confidence"], "exposed_km": 0.0, "bridge": True, "geometry": conn})
    run = {}
    for k in range(len(parent)):
        run[find(k)] = run.get(find(k), 0.0) + plen[k]
    for k, ln in extra:
        run[find(k)] += ln
    by_row = {}
    for (i, _), k in pid.items():
        by_row[i] = max(by_row.get(i, 0.0), run[find(k)])
    for r, (k, _) in zip(rows, extra):
        r["_run"] = run[find(k)]
    return rows, by_row


def _bridge_gaps(exp: gpd.GeoDataFrame, max_gap_m: float = 60.0, roads=None) -> gpd.GeoDataFrame:
    """DISPLAY ONLY: connectors across gaps under `max_gap_m` between exposed pieces of the same road, so a road
    reads as one continuous exposed stretch on the map instead of beads and dashes. Done once per estimate
    (lower bound / reported / upper bound), because each shows a different set of pieces: connectors carry
    bm = the estimate they belong to, exposed_km = 0 and bridge = True, and are never part of any length statistic
    (those come from exposure.py). Every row also gets run_c / run_b / run_l: the length in metres of the connected
    stretch it belongs to under each estimate, so the map can hide isolated crumbs when zoomed out."""
    ways = {}
    if roads is not None and "osm_id" in getattr(roads, "columns", ()):
        for oid, geom in zip(roads["osm_id"], roads.geometry):
            if geom is not None and geom.geom_type == "LineString":
                ways.setdefault(oid, []).append(geom)
    out = exp.copy()
    out["bridge"] = False
    out["bm"] = ""
    rows_all = []
    cols = ("run_c", "run_b", "run_l")
    for (mode, tiers), col in zip((("conservative", ("high",)), ("baseline", ("high", "medium")),
                                   ("liberal", ("high", "medium", "uncertain"))), cols):
        rows, by_row = _connect(exp[exp["confidence"].isin(tiers)], max_gap_m, ways)
        out[col] = [int(round(by_row.get(i, 0.0))) for i in exp.index]
        for r in rows:
            run = int(round(r.pop("_run")))
            r.update({"bm": mode, "run_c": run, "run_b": run, "run_l": run})
        rows_all += rows
    if not rows_all:
        return out
    conn = gpd.GeoDataFrame(rows_all, geometry="geometry", crs=exp.crs)
    return gpd.GeoDataFrame(pd.concat([out, conn], ignore_index=True), geometry="geometry", crs=exp.crs)


def _crop_vectors(det: Detection, cropland, aoi_mask, tol_m: float = 6.0, min_ha: float = 0.05) -> tuple[dict, dict]:
    """Cropland inside each flood tier as EPSG:4326 polygons, for DISPLAY only (drawn as a dot pattern above the
    water, and switched per tier with the estimate). The hectares always come from the raster count in exposure.py."""
    from rasterio.features import shapes
    from shapely.geometry import shape
    tier = np.where(np.asarray(cropland).astype(bool) & np.asarray(aoi_mask).astype(bool), np.asarray(det.tier), 0).astype(np.uint8)
    tr = Transformer.from_crs(det.grid.crs, "EPSG:4326", always_xy=True)
    enc, stats = {}, {}
    for v, n in ((int(T_HIGH), "high"), (int(T_MEDIUM), "medium"), (int(T_LOW), "low")):
        m = tier == v
        polys = [shape(geom) for geom, _ in shapes(m.astype(np.uint8), mask=m, transform=det.grid.transform, connectivity=4)]
        polys = [p for p in polys if p.area >= min_ha * 1e4]
        simp = shapely.simplify(np.asarray(polys, dtype=object), tol_m, preserve_topology=True) if polys else []
        out = [x for x in shapely.get_parts(simp) if x.geom_type == "Polygon" and not x.is_empty] if len(polys) else []
        enc[n] = _encode(out, tr)
        stats[n] = len(out)
    return enc, stats


def _perm_vectors(det: Detection, tol_m: float = 6.0) -> gpd.GeoDataFrame:
    """Permanent water as polygons, for a sharp outline when zoomed in (display only)."""
    from rasterio.features import shapes
    from shapely.geometry import shape
    m = np.asarray(det.perm_water).astype(bool)
    rows = [{"geometry": shape(geom).simplify(tol_m, preserve_topology=True)}
            for geom, _ in shapes(m.astype(np.uint8), mask=m, transform=det.grid.transform, connectivity=4)]
    return gpd.GeoDataFrame(rows, geometry="geometry", crs=det.grid.crs)


def export(outdir: Path, det: Detection, aoi, aoi_mask, cropland, builtup, roads, pieces, metrics,
           by_class_modes: dict, val, dev, prio, provenance: dict, log=print) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    wp = Warper(det)

    # --- SAR evidence (filtered VV, the exact input the detector sees) ----
    pre8 = wp.warp(_stretch(det.vv_pre, -22, -2), Resampling.bilinear)
    post8 = wp.warp(_stretch(det.vv_post, -22, -2), Resampling.bilinear)
    Image.fromarray(pre8, "L").save(outdir / "sar_pre_vv.jpg", quality=82)
    Image.fromarray(post8, "L").save(outdir / "sar_post_vv.jpg", quality=82)
    # change composite: R = pre, G = B = post -> a backscatter DROP shows red, a rise shows cyan
    Image.fromarray(np.dstack([pre8, post8, post8]), "RGB").save(outdir / "sar_change_rgb.jpg", quality=82)

    # --- map layers --------------------------------------------------------
    tier = wp.warp(det.tier, Resampling.nearest)
    _mask_png(outdir / "flood_high.png", tier == T_HIGH, COLORS["high"])
    _mask_png(outdir / "flood_medium.png", tier == T_MEDIUM, COLORS["medium"])
    _mask_png(outdir / "flood_low.png", tier == T_LOW, COLORS["low"])
    _mask_png(outdir / "permanent_water.png", wp.warp(det.perm_water.astype(np.uint8), Resampling.nearest) == 1,
              COLORS["perm"])
    _mask_png(outdir / "exposed_cropland.png",
              wp.warp((det.flood & cropland & aoi_mask).astype(np.uint8), Resampling.nearest) == 1, COLORS["crop"])
    _mask_png(outdir / "builtup.png", wp.warp(builtup.astype(np.uint8), Resampling.nearest) == 1, COLORS["built"])

    # --- vectors -----------------------------------------------------------
    keep = [c for c in ("osm_id", "highway", "name", "ref", "is_drivable", "confidence", "exposed_km", "geometry")
            if c in pieces.columns]
    exp = pieces[keep].copy()
    exp["exposed_km"] = exp["exposed_km"].round(3)
    n_pieces = len(exp)
    exp = _bridge_gaps(exp, 60.0, roads)  # display only: joins gaps under 60 m; the km numbers never use these connectors
    exp = exp.drop(columns=[c for c in ("osm_id",) if c in exp.columns])
    log(f"  exposed roads for display: {n_pieces} pieces + {len(exp) - n_pieces} gap connectors (< 60 m, display only)")
    ctx = roads[["highway", "is_drivable", "geometry"]].copy()
    ctx["geometry"] = ctx.geometry.simplify(5)

    def pts(df, extra=()):
        keep = [c for c in df.columns if c not in ("geometry",)]
        return {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [float(r["lon"]), float(r["lat"])]},
             "properties": {k: (None if (isinstance(r[k], float) and np.isnan(r[k])) else
                                (r[k].item() if hasattr(r[k], "item") else r[k])) for k in keep}}
            for _, r in df.iterrows()]}

    data = {
        "provenance": provenance,
        "corners": wp.corners,
        "metrics": {m: {k: round(float(v), 2) for k, v in row.items()} for m, row in metrics.iterrows()},
        "roads_by_class": {m: json.loads(df.drop(columns=["note"]).to_json(orient="records"))
                           for m, df in by_class_modes.items()},
        "validation_counts": provenance["validation_counts"],
        "aoi": _geojson(aoi[["geometry"]]),
        "roads_exposed": _geojson(exp),
        "perm": _geojson(_perm_vectors(det), 1e-5),
        "roads_context": _geojson(ctx, 1e-5),
        "priority": pts(prio),
        "validation": pts(val),
        "dev": pts(dev),
    }
    js = "window.FLOODSCOPE = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n"
    (outdir / "data.js").write_text(js, encoding="utf-8")
    # flood vectors: baseline tiers load with the page, the weak-evidence tier is loaded lazily by app.js
    for tol, low_ha in ((7.5, 0.0), (9.0, 0.05), (12.0, 0.25), (16.0, 0.5)):
        enc, st = _tier_vectors(det, tol, low_ha)
        vjs = ('window.FLOODSCOPE_VEC = {"scale":1000000,"low_url":"data/flood_vectors_low.js","tiers":{"high":%s,"medium":%s}};\n'
               % (enc["high"], enc["medium"]))
        ljs = 'window.FLOODSCOPE_VEC_LOW = {"scale":1000000,"tiers":{"low":%s}};\n' % enc["low"]
        if len(vjs) <= 6.0e6 and len(ljs) <= 6.0e6:
            break
    (outdir / "flood_vectors.js").write_text(vjs, encoding="utf-8")
    (outdir / "flood_vectors_low.js").write_text(ljs, encoding="utf-8")
    log(f"  flood_vectors.js: {len(vjs) / 1e6:.2f} MB, flood_vectors_low.js: {len(ljs) / 1e6:.2f} MB "
        f"(coverage tolerance {tol} m; polygons: {st['high']} high, {st['medium']} medium, {st['low']} low)")
    # cropland inside the water, per tier, loaded by app.js when the layer is switched on
    for tol, c_ha in ((6.0, 0.05), (8.0, 0.1), (10.0, 0.2), (14.0, 0.5)):
        cenc, cst = _crop_vectors(det, cropland, aoi_mask, tol, c_ha)
        cjs = ('window.FLOODSCOPE_CROP = {"scale":1000000,"tiers":{"high":%s,"medium":%s,"low":%s}};\n'
               % (cenc["high"], cenc["medium"], cenc["low"]))
        if len(cjs) <= 3.0e6:
            break
    (outdir / "cropland_vectors.js").write_text(cjs, encoding="utf-8")
    log(f"  cropland_vectors.js: {len(cjs) / 1e6:.2f} MB (tolerance {tol} m; polygons: {cst['high']} high, "
        f"{cst['medium']} medium, {cst['low']} low; display only)")
    size = sum(f.stat().st_size for f in outdir.iterdir()) / 1e6
    log(f"  dashboard/data: {len(list(outdir.iterdir()))} files, {size:.1f} MB")
