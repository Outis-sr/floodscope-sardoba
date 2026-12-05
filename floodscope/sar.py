"""SAR loading, speckle filtering and confidence-tiered flood detection.

Method in one paragraph
-----------------------
Smooth open water reflects the radar pulse away from the sensor (specular
reflection), so newly flooded land turns dark in both VV and VH. We therefore
look for a *directional decrease* (post minus pre, in dB, below a negative
threshold). An undirected |post - pre| would also flag the drained margins of
the Sardoba reservoir, where backscatter went UP after the breach. Permanent
water is removed with the supplied mask. Evidence from VV change, VH change and
post-event darkness is combined into three nested tiers instead of one binary
answer.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from scipy import ndimage as ndi
from skimage.filters import threshold_otsu

from .config import FILES, SAR_NODATA, DetectionParams

# tier codes written to rasters
T_NONE, T_HIGH, T_MEDIUM, T_LOW = 0, 1, 2, 3
TIER_NAME = {T_NONE: "none", T_HIGH: "high", T_MEDIUM: "medium", T_LOW: "uncertain"}
CONN8 = np.ones((3, 3), dtype=bool)


@dataclass
class Grid:
    transform: rasterio.Affine
    crs: object
    shape: tuple

    @property
    def px_area_ha(self) -> float:
        return abs(self.transform.a * self.transform.e) / 10_000.0

    def rowcol(self, x: float, y: float) -> tuple[int, int]:
        col = int((x - self.transform.c) / self.transform.a)
        row = int((y - self.transform.f) / self.transform.e)
        return row, col

    def xy(self, row: float, col: float) -> tuple[float, float]:
        """Centre coordinate of a (possibly fractional) pixel index."""
        return (self.transform.c + (col + 0.5) * self.transform.a,
                self.transform.f + (row + 0.5) * self.transform.e)


def read_band(pack: Path, key: str) -> tuple[np.ndarray, Grid]:
    with rasterio.open(pack / FILES[key]) as src:
        return src.read(1), Grid(src.transform, src.crs, src.shape)


def lee_filter_db(db: np.ndarray, window: int, enl: float) -> np.ndarray:
    """Lee MMSE speckle filter. Runs in linear power, returns dB.

    Flat areas (variation ~ pure speckle) are replaced by the local mean, while
    edges and point targets (variation >> speckle) are preserved. NoData pixels
    are excluded from the local statistics and stay NaN.
    """
    valid = np.isfinite(db) & (db != SAR_NODATA)
    x = np.where(valid, 10.0 ** (np.where(valid, db, 0.0) / 10.0), 0.0).astype(np.float64)
    w = ndi.uniform_filter(valid.astype(np.float64), window, mode="nearest")
    w = np.maximum(w, 1e-9)
    mean = ndi.uniform_filter(x, window, mode="nearest") / w
    mean_sq = ndi.uniform_filter(x * x, window, mode="nearest") / w
    var = np.maximum(mean_sq - mean * mean, 0.0)
    cu2 = 1.0 / enl                                   # speckle variation coefficient^2
    ci2 = var / np.maximum(mean * mean, 1e-12)        # observed variation coefficient^2
    k = np.clip(1.0 - cu2 / np.maximum(ci2, 1e-12), 0.0, 1.0)
    out = 10.0 * np.log10(np.maximum(mean + k * (x - mean), 1e-6))
    out[~valid] = np.nan
    return out.astype(np.float32)


@dataclass
class Detection:
    grid: Grid
    vv_pre: np.ndarray
    vv_post: np.ndarray
    vh_pre: np.ndarray
    vh_post: np.ndarray
    d_vv: np.ndarray
    d_vh: np.ndarray
    perm_water: np.ndarray       # bool
    tier: np.ndarray             # uint8: 0 none, 1 high, 2 medium, 3 low/uncertain
    thresholds: dict

    @property
    def flood(self) -> np.ndarray:
        """Baseline 'likely newly flooded' mask = high + medium tiers."""
        return (self.tier == T_HIGH) | (self.tier == T_MEDIUM)

    def mode_mask(self, mode: str) -> np.ndarray:
        if mode == "conservative":
            return self.tier == T_HIGH
        if mode == "baseline":
            return self.flood
        if mode == "liberal":
            return self.tier != T_NONE
        raise ValueError(mode)


def _clean(mask: np.ndarray, p: DetectionParams) -> np.ndarray:
    """Drop 8-connected patches below the minimum mapping unit, then fill
    enclosed 4-connected holes up to the same size."""
    labels, _ = ndi.label(mask, structure=CONN8)
    sizes = np.bincount(labels.ravel())
    keep = sizes >= p.min_patch_px
    keep[0] = False
    mask = keep[labels]
    holes, _ = ndi.label(~mask)
    hole_sizes = np.bincount(holes.ravel())
    fill = hole_sizes <= p.max_hole_px
    fill[0] = False
    return mask | fill[holes]


def detect(pack: Path, p: DetectionParams, aoi_mask: np.ndarray | None = None,
           log=print) -> Detection:
    vv_pre_raw, grid = read_band(pack, "vv_pre")
    vv_post_raw, _ = read_band(pack, "vv_post")
    vh_pre_raw, _ = read_band(pack, "vh_pre")
    vh_post_raw, _ = read_band(pack, "vh_post")
    perm_raw, _ = read_band(pack, "perm_water")
    perm = perm_raw == 1

    vv_pre, vv_post, vh_pre, vh_post = (
        lee_filter_db(a, p.lee_window, p.lee_enl)
        for a in (vv_pre_raw, vv_post_raw, vh_pre_raw, vh_post_raw)
    )
    d_vv = vv_post - vv_pre          # directional: negative = got darker
    d_vh = vh_post - vh_pre

    valid = np.isfinite(d_vv) & np.isfinite(d_vh) & ~perm
    if aoi_mask is not None:
        valid &= aoi_mask

    # Label-free scene statistics: Otsu split of the post-event histograms
    # separates the dark (water-like) mode from the bright (land) mode.
    vv_dark = float(threshold_otsu(vv_post[valid]))
    vh_dark = float(threshold_otsu(vh_post[valid]))
    log(f"  Otsu dark limits (post scene, label-free): VV < {vv_dark:.2f} dB, VH < {vh_dark:.2f} dB")

    dec_vv = d_vv < p.d_vv_strong
    dec_vh = d_vh < p.d_vh_strong
    darkish = (vv_post < vv_dark) | (vh_post < vh_dark)

    # HIGH: both polarisations dropped AND the surface is open-water dark.
    high_raw = valid & dec_vv & dec_vh & (vv_post < p.vv_post_open_water)
    # MEDIUM: at least one polarisation dropped AND the surface is dark-ish.
    med_raw = valid & (dec_vv | dec_vh) & darkish & ~high_raw
    # LOW / uncertain: a strong drop that is not dark, or a weak drop that is.
    weak = (d_vv < p.d_weak) | (d_vh < p.d_weak)
    low_raw = valid & ~high_raw & ~med_raw & ((dec_vv | dec_vh) | (weak & darkish))

    baseline = _clean(high_raw | med_raw, p) & valid
    liberal = _clean(high_raw | med_raw | low_raw, p) & valid

    tier = np.zeros(grid.shape, dtype=np.uint8)
    tier[liberal] = T_LOW
    tier[baseline] = T_MEDIUM
    tier[baseline & high_raw] = T_HIGH

    thresholds = {
        "d_vv_strong_db": p.d_vv_strong, "d_vh_strong_db": p.d_vh_strong,
        "d_weak_db": p.d_weak, "vv_post_open_water_db": p.vv_post_open_water,
        "vv_post_dark_otsu_db": round(vv_dark, 2), "vh_post_dark_otsu_db": round(vh_dark, 2),
        "lee_window_px": p.lee_window, "lee_enl": p.lee_enl,
        "min_patch_ha": p.min_patch_px * grid.px_area_ha,
        "max_hole_ha": p.max_hole_px * grid.px_area_ha,
    }
    return Detection(grid, vv_pre, vv_post, vh_pre, vh_post, d_vv, d_vh, perm, tier, thresholds)
