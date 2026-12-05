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
    exp = pieces[["highway", "name", "ref", "is_drivable", "confidence", "exposed_km", "geometry"]].copy()
    exp["exposed_km"] = exp["exposed_km"].round(3)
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
        "roads_context": _geojson(ctx, 1e-5),
        "priority": pts(prio),
        "validation": pts(val),
        "dev": pts(dev),
    }
    js = "window.FLOODSCOPE = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n"
    (outdir / "data.js").write_text(js, encoding="utf-8")
    size = sum(f.stat().st_size for f in outdir.iterdir()) / 1e6
    log(f"  dashboard/data: {len(list(outdir.iterdir()))} files, {size:.1f} MB")
