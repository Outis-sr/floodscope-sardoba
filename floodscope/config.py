"""Central configuration: paths, fixed detection parameters, weights.

Every number that influences the flood map lives here. Parameters were chosen
from SAR physics, label-free scene statistics (Otsu) and the 10 development
points ONLY (see scripts/tune_on_dev.py and README section 3). The 36 validation
points were never used to choose or adjust any value in this file.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field, asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACK_NAME = "uzspace_ch1_sardoba_flood_pack"


def find_pack(explicit: str | None = None) -> Path:
    """Locate the unzipped data pack (not committed to git)."""
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    if os.environ.get("SARDOBA_PACK"):
        candidates.append(Path(os.environ["SARDOBA_PACK"]))
    candidates += [
        ROOT / "data" / PACK_NAME,
        ROOT / "data" / "pack" / PACK_NAME,
        ROOT / PACK_NAME,
    ]
    for c in candidates:
        if (c / "02_sar").is_dir():
            return c
    raise FileNotFoundError(
        "Data pack not found. Unzip uzspace_ch1_sardoba_flood_pack.zip into "
        f"{ROOT / 'data'} (see README section 2) or pass --pack <folder>."
    )


FILES = {
    "aoi": "01_aoi/pilot_boundary.gpkg",
    "vv_pre": "02_sar/s1a_pre_20200423_vv_db.tif",
    "vh_pre": "02_sar/s1a_pre_20200423_vh_db.tif",
    "vv_post": "02_sar/s1a_post_20200505_vv_db.tif",
    "vh_post": "02_sar/s1a_post_20200505_vh_db.tif",
    "jrc": "03_water/jrc_gsw_occurrence_2020.tif",
    "perm_water": "03_water/permanent_water_mask.tif",
    "cropland": "04_exposure/cropland_mask_2020.tif",
    "worldcover": "04_exposure/worldcover_2020_10m.tif",
    "roads": "04_exposure/osm_roads.gpkg",
    "dev": "05_validation/dev_examples.gpkg",
    "val": "05_validation/validation_points.gpkg",
}

ANALYSIS_EPSG = 32642
PRE_DATE = "2020-04-23"
POST_DATE = "2020-05-05"
BREACH_DATE = "2020-05-01"
PRE_SCENE = "S1A_IW_GRDH_1SDV_20200423T012955_20200423T013020_032248_03BAF3_rtc"
POST_SCENE = "S1A_IW_GRDH_1SDV_20200505T012956_20200505T013021_032423_03C11E_rtc"
SAR_NODATA = -9999.0


@dataclass(frozen=True)
class DetectionParams:
    # --- speckle filter -------------------------------------------------
    lee_window: int = 5          # 5x5 px = 50 m; Lee MMSE filter in linear power
    lee_enl: float = 4.4         # equivalent number of looks of S1 IW GRDH
    # --- directional change (post - pre, dB). NEGATIVE = decrease only --
    d_vv_strong: float = -3.0    # halving of VV power
    d_vh_strong: float = -3.0    # halving of VH power
    d_weak: float = -2.0         # weak decrease, only used for the "low" tier
    # --- absolute darkness of the post-event surface --------------------
    vv_post_open_water: float = -15.0   # smooth open water (dev flooded: -16.4..-19.0)
    # "dark-ish" limits are NOT hand-set: they are the Otsu split of the
    # post-event scene histogram, computed at run time and logged.
    # --- clean-up -------------------------------------------------------
    min_patch_px: int = 50       # 0.5 ha minimum mapping unit (8-connected)
    max_hole_px: int = 50        # fill enclosed holes up to 0.5 ha
    # --- exposure context ----------------------------------------------
    settlement_buffer_m: float = 200.0  # built-up within this distance of flood margin


@dataclass(frozen=True)
class PriorityParams:
    cell_m: int = 1000           # screening grid cell (1 km)
    w_road: float = 0.35
    w_crop: float = 0.30
    w_settlement: float = 0.25
    w_audit: float = 0.10
    n_ranked: int = 12           # top multi-criteria locations
    n_audit: int = 3             # extra high-impact *uncertain* zones
    min_spacing_m: float = 2000  # non-maximum suppression distance
    road_weights: dict = field(default_factory=lambda: {
        "motorway": 1.0, "trunk": 1.0, "primary": 0.9, "secondary": 0.75,
        "tertiary": 0.6, "unclassified": 0.4, "residential": 0.35,
        "living_street": 0.35, "service": 0.15, "track": 0.10,
        "path": 0.05, "footway": 0.05, "construction": 0.05,
    })

    def road_weight(self, highway: str) -> float:
        return self.road_weights.get(str(highway).replace("_link", ""), 0.05)


DETECT = DetectionParams()
PRIORITY = PriorityParams()


def params_dict() -> dict:
    return {"detection": asdict(DETECT), "priority": asdict(PRIORITY)}
