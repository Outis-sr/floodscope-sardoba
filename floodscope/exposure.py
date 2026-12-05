"""Exposure analysis in EPSG:32642: flood polygons, cropland, clipped roads."""
from __future__ import annotations

from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio import features
from scipy import ndimage as ndi
from shapely.geometry import shape

from .config import ANALYSIS_EPSG, FILES, DetectionParams
from .sar import T_HIGH, T_LOW, T_MEDIUM, TIER_NAME, Detection, Grid, read_band

MODES = ("conservative", "baseline", "liberal")
MODE_TIERS = {"conservative": ["high"], "baseline": ["high", "medium"],
              "liberal": ["high", "medium", "uncertain"]}


def load_aoi(pack: Path, grid: Grid) -> tuple[gpd.GeoDataFrame, np.ndarray]:
    aoi = gpd.read_file(pack / FILES["aoi"])
    assert aoi.crs.to_epsg() == ANALYSIS_EPSG, "pilot boundary must be EPSG:32642"
    mask = features.rasterize(
        [(g, 1) for g in aoi.geometry], out_shape=grid.shape,
        transform=grid.transform, fill=0, dtype="uint8", all_touched=False) == 1
    return aoi, mask


def tier_polygons(det: Detection) -> gpd.GeoDataFrame:
    """Vectorise the tier raster (high / medium / uncertain) into polygons."""
    recs = []
    for geom, val in features.shapes(det.tier, mask=det.tier > 0, transform=det.grid.transform):
        recs.append({"confidence": TIER_NAME[int(val)], "geometry": shape(geom)})
    gdf = gpd.GeoDataFrame(recs, crs=det.grid.crs)
    gdf["area_ha"] = (gdf.geometry.area / 10_000.0).round(4)
    return gdf


def clip_roads(pack: Path, tiers: gpd.GeoDataFrame) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame]:
    """Clip roads to the flood polygons. Length = length of the part INSIDE the
    flood footprint, never the full length of a segment that merely touches it."""
    roads = gpd.read_file(pack / FILES["roads"])
    assert roads.crs.to_epsg() == ANALYSIS_EPSG
    roads["is_drivable"] = roads["is_drivable"].astype(bool)
    cols = ["osm_id", "highway", "name", "ref", "surface", "is_drivable", "geometry"]
    pieces = gpd.overlay(roads[cols], tiers[["confidence", "geometry"]],
                         how="intersection", keep_geom_type=True)
    pieces = pieces[~pieces.geometry.is_empty].copy()
    pieces["exposed_m"] = pieces.geometry.length
    pieces = pieces[pieces["exposed_m"] > 0].reset_index(drop=True)
    pieces["exposed_km"] = pieces["exposed_m"] / 1000.0
    return roads, pieces


def roads_by_class(roads: gpd.GeoDataFrame, pieces: gpd.GeoDataFrame, mode: str = "baseline") -> pd.DataFrame:
    sel = pieces[pieces["confidence"].isin(MODE_TIERS[mode])]
    exp = sel.groupby("highway")["exposed_km"].sum()
    base = roads.assign(km=roads.geometry.length / 1000.0).groupby("highway").agg(
        is_drivable=("is_drivable", "first"), mapped_km=("km", "sum"))
    out = base.join(exp).fillna({"exposed_km": 0.0}).reset_index()
    out["exposed_share_pct"] = (100 * out["exposed_km"] / out["mapped_km"]).round(1)
    out["exposed_km"] = out["exposed_km"].round(3)
    out["mapped_km"] = out["mapped_km"].round(3)
    out["note"] = "indicative: OSM geometry postdates May 2020; potentially exposed, not confirmed closure"
    out = out.sort_values(["is_drivable", "exposed_km"], ascending=[False, False])
    return out[["highway", "is_drivable", "exposed_km", "mapped_km", "exposed_share_pct", "note"]]


def compute_metrics(det: Detection, aoi_mask: np.ndarray, cropland: np.ndarray,
                    builtup: np.ndarray, pieces: gpd.GeoDataFrame,
                    p: DetectionParams) -> pd.DataFrame:
    """The four required numbers (plus context) for all three sensitivity modes."""
    ha = det.grid.px_area_ha
    rows = []
    for mode in MODES:
        m = det.mode_mask(mode) & aoi_mask
        sel = pieces[pieces["confidence"].isin(MODE_TIERS[mode])]
        near = ndi.distance_transform_edt(~m, sampling=abs(det.grid.transform.a)) <= p.settlement_buffer_m
        rows.append({
            "mode": mode,
            "flood_ha": m.sum() * ha,
            "cropland_ha": (m & cropland).sum() * ha,
            "drivable_km": sel.loc[sel["is_drivable"], "exposed_km"].sum(),
            "all_roads_km": sel["exposed_km"].sum(),
            "builtup_inside_ha": (m & builtup).sum() * ha,
            "builtup_within_buffer_ha": (near & builtup & aoi_mask).sum() * ha,
        })
    return pd.DataFrame(rows).set_index("mode")


def load_exposure_layers(pack: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    crop, _ = read_band(pack, "cropland")
    wc, _ = read_band(pack, "worldcover")
    return crop == 1, wc == 50, wc


def write_mask_tif(path: Path, mask: np.ndarray, grid: Grid, nodata: int = 255) -> None:
    profile = dict(driver="GTiff", height=grid.shape[0], width=grid.shape[1], count=1,
                   dtype="uint8", crs=grid.crs, transform=grid.transform, nodata=nodata,
                   compress="deflate", tiled=True)
    with rasterio.open(path, "w", **profile) as dst:
        dst.write(mask.astype("uint8"), 1)


__all__ = ["MODES", "MODE_TIERS", "load_aoi", "tier_polygons", "clip_roads", "roads_by_class",
           "compute_metrics", "load_exposure_layers", "write_mask_tif", "T_HIGH", "T_MEDIUM", "T_LOW"]
