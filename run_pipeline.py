"""One command rebuilds every deliverable in outputs/ from the raw data pack.

    python run_pipeline.py                # uses data/uzspace_ch1_sardoba_flood_pack
    python run_pipeline.py --pack <dir>   # explicit pack folder
    python run_pipeline.py --no-web       # skip dashboard layers

All areas (ha) and lengths (km) are computed in EPSG:32642 inside
01_aoi/pilot_boundary.gpkg.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import geopandas as gpd
import pandas as pd

from floodscope import __version__
from floodscope import config as cfg
from floodscope import exposure as ex
from floodscope import priority as pr
from floodscope import validation as va
from floodscope.sar import detect

INDICATIVE = "indicative: OSM geometry postdates May 2020; clipped length inside flood footprint"


def log(msg: str) -> None:
    print(msg, flush=True)


def write_gpkg(gdf: gpd.GeoDataFrame, path: Path, layer: str) -> None:
    if path.exists():
        path.unlink()
    assert gdf.crs.to_epsg() == cfg.ANALYSIS_EPSG
    gdf.to_file(path, layer=layer, driver="GPKG")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pack", help="folder of the unzipped data pack")
    ap.add_argument("--out", default=str(cfg.ROOT / "outputs"))
    ap.add_argument("--no-web", action="store_true", help="do not export dashboard layers")
    args = ap.parse_args(argv)

    t0 = time.time()
    pack = cfg.find_pack(args.pack)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    log(f"FloodScope Sardoba v{__version__}\n  pack: {pack}\n  out:  {out}")

    # 1. detection ---------------------------------------------------------
    log("[1/6] SAR detection (Lee filter, directional dual-pol decrease, permanent water removed)")
    from floodscope.sar import read_band
    _, grid = read_band(pack, "vv_pre")
    assert grid.crs.to_epsg() == cfg.ANALYSIS_EPSG, "SAR grid must be EPSG:32642"
    aoi, aoi_mask = ex.load_aoi(pack, grid)
    det = detect(pack, cfg.DETECT, aoi_mask, log)
    cropland, builtup, worldcover = ex.load_exposure_layers(pack)

    # 2. exposure ----------------------------------------------------------
    log("[2/6] Exposure in EPSG:32642 (cropland, clipped roads, built-up)")
    tiers = ex.tier_polygons(det)
    roads, pieces = ex.clip_roads(pack, tiers)
    metrics = ex.compute_metrics(det, aoi_mask, cropland, builtup, pieces, cfg.DETECT)
    by_class_modes = {m: ex.roads_by_class(roads, pieces, m) for m in ex.MODES}
    by_class = by_class_modes["baseline"]
    b = metrics.loc["baseline"]
    assert abs(by_class["exposed_km"].sum() - b.all_roads_km) < 0.01
    assert abs(by_class.loc[by_class.is_drivable, "exposed_km"].sum() - b.drivable_km) < 0.01

    # 3. validation (read-only on the frozen map) --------------------------
    log("[3/6] Diagnostic sample check on 36 validation points (no tuning)")
    val = va.run_validation(pack, det, "val", "suggested_label")
    counts = va.category_counts(val)
    assert len(val) == 36 and sum(counts.values()) == 36
    dev = va.run_validation(pack, det, "dev", "label")

    # 4. priority ----------------------------------------------------------
    log("[4/6] Priority inspection engine")
    prio, cells = pr.build_priority(det, aoi_mask, cropland, builtup, pieces, cfg.DETECT, cfg.PRIORITY)
    assert len(prio) >= 10

    # 5. write outputs -----------------------------------------------------
    log("[5/6] Writing outputs/")
    rng = f"sensitivity range {metrics.flood_ha.min():.0f} to {metrics.flood_ha.max():.0f} ha"
    summary = pd.DataFrame([
        ("likely_newly_flooded_area", round(b.flood_ha, 1), "ha",
         f"S1A {cfg.POST_DATE} vs {cfg.PRE_DATE}; directional VV/VH decrease; permanent_water_mask == 1 and "
         f"reservoir drawdown excluded; high+medium confidence tiers; {rng}"),
        ("potentially_exposed_cropland", round(b.cropland_ha, 1), "ha",
         "flood mask AND cropland_mask_2020.tif == 1 (ESA WorldCover 2020 class 40); potentially exposed, "
         "not confirmed crop loss"),
        ("potentially_exposed_drivable_roads", round(b.drivable_km, 2), "km",
         f"osm_roads.gpkg is_drivable == True; {INDICATIVE}"),
        ("potentially_exposed_all_roads", round(b.all_roads_km, 2), "km",
         f"all highway classes, see exposed_roads_by_class.csv; {INDICATIVE}"),
        ("diag_correctly_detected_flooding", counts["correctly_detected_flooding"], "count",
         "Reference=flooded / Map=flooded (from 36 validation points; sample only, not area-wide accuracy)"),
        ("diag_false_positives", counts["false_positive"], "count", "Reference=non_flooded / Map=flooded"),
        ("diag_missed_flooding", counts["missed_flooding"], "count", "Reference=flooded / Map=non_flooded"),
        ("diag_correctly_non_flooded", counts["correctly_non_flooded"], "count",
         "Reference=non_flooded / Map=non_flooded"),
        ("diag_uncertain_cases", counts["uncertain_case"], "count",
         "Reference label = uncertain only (8 points); reported, not scored"),
    ], columns=["metric", "value", "unit", "notes"], dtype=object)
    summary.to_csv(out / "summary_metrics.csv", index=False)

    by_class.to_csv(out / "exposed_roads_by_class.csv", index=False)
    val.to_csv(out / "validation_results.csv", index=False)
    dev.to_csv(out / "dev_points_check.csv", index=False)
    metrics.round(2).reset_index().to_csv(out / "sensitivity_metrics.csv", index=False)

    prio_csv = prio.drop(columns=["kind"])
    prio_csv.to_csv(out / "priority_locations.csv", index=False)
    prio_gdf = gpd.GeoDataFrame(prio_csv, geometry=gpd.points_from_xy(prio.lon, prio.lat), crs="EPSG:4326")
    prio_gdf.to_file(out / "priority_locations.geojson", driver="GeoJSON")
    (out / "field_verification_pack_galileo.geojson").write_text(
        json.dumps(pr.field_pack(prio), indent=1), encoding="utf-8")

    flood_polys = tiers[tiers.confidence.isin(["high", "medium"])].reset_index(drop=True)
    flood_polys.insert(0, "patch_id", range(1, len(flood_polys) + 1))
    flood_polys["pre_date"], flood_polys["post_date"] = cfg.PRE_DATE, cfg.POST_DATE
    write_gpkg(flood_polys, out / "new_flood_extent.gpkg", "new_flood_extent")
    unc = tiers[tiers.confidence == "uncertain"].reset_index(drop=True)
    write_gpkg(unc, out / "uncertain_zone.gpkg", "uncertain_zone")

    exp_roads = pieces[pieces.confidence.isin(["high", "medium"])].copy()
    exp_roads["exposed_km"] = exp_roads["exposed_km"].round(4)
    exp_roads["exposed_m"] = exp_roads["exposed_m"].round(1)
    exp_roads["status"] = "potentially exposed (indicative)"
    write_gpkg(exp_roads, out / "exposed_roads.gpkg", "exposed_roads")

    ex.write_mask_tif(out / "exposed_cropland.tif", det.flood & cropland & aoi_mask, grid)
    ex.write_mask_tif(out / "flood_confidence.tif", det.tier, grid)

    provenance = {
        "tool": f"FloodScope Sardoba v{__version__}",
        "event": "Sardoba dam breach, Syrdarya Region, Uzbekistan", "breach_date": cfg.BREACH_DATE,
        "pre_scene": cfg.PRE_SCENE, "pre_date": cfg.PRE_DATE,
        "post_scene": cfg.POST_SCENE, "post_date": cfg.POST_DATE,
        "sensor": "Copernicus Sentinel-1A IW GRD, gamma0 RTC dB, relative orbit 151 descending, 10 m",
        "analysis_crs": f"EPSG:{cfg.ANALYSIS_EPSG}", "pilot_area_ha": round(float(aoi_mask.sum() * grid.px_area_ha), 1),
        "permanent_water_rule": "permanent_water_mask.tif == 1 (JRC GSW occurrence >= 80% or WorldCover 2020 == 80)",
        "thresholds": det.thresholds, "parameters": cfg.params_dict(),
        "tuning": "10 development points + label-free Otsu statistics only; 36 validation points never used",
        "validation_counts": counts,
        "interpretation": "Assets inside the footprint are POTENTIALLY EXPOSED. Not confirmed damage, closure or presence of people.",
    }
    (out / "run_provenance.json").write_text(json.dumps(provenance, indent=1), encoding="utf-8")

    # 6. dashboard ---------------------------------------------------------
    if not args.no_web:
        log("[6/6] Exporting dashboard layers")
        from floodscope import webexport
        webexport.export(cfg.ROOT / "dashboard" / "data", det, aoi, aoi_mask, cropland, builtup,
                         roads, pieces, metrics, by_class_modes, val, dev, prio, provenance, log)

    log("\n=== REQUIRED NUMBERS (baseline, inside pilot boundary, EPSG:32642) ===")
    log(f"  Likely newly flooded area ............ {b.flood_ha:>10,.1f} ha   ({rng})")
    log(f"  Potentially exposed cropland ......... {b.cropland_ha:>10,.1f} ha")
    log(f"  Potentially exposed drivable roads ... {b.drivable_km:>10,.2f} km  (indicative)")
    log(f"  Potentially exposed all mapped roads . {b.all_roads_km:>10,.2f} km  (indicative)")
    log("=== SAMPLE CHECK (36 points, sample only) ===")
    for k, v in counts.items():
        log(f"  {k:<30} {v:>3}")
    log(f"  {'TOTAL':<30} {sum(counts.values()):>3}")
    log(f"Priority locations: {len(prio)}   |   done in {time.time() - t0:.1f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
