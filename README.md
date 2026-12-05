# FloodScope Sardoba

Confidence-aware flood mapping and exposure analysis for the **Sardoba dam breach** (Syrdarya Region,
Uzbekistan, 1 May 2020), built on Copernicus Sentinel-1 SAR for Uzspace Hackathon Challenge 1.

One command rebuilds every deliverable from the raw data pack in about 45 seconds on a laptop:

```
python run_pipeline.py
```

| Required number (inside `pilot_boundary.gpkg`, EPSG:32642) | Baseline | Conservative to liberal |
|---|---|---|
| Likely newly flooded area | **14,043 ha** | 8,721 to 16,272 ha |
| Potentially exposed cropland | **7,770 ha** | 4,388 to 9,329 ha |
| Potentially exposed drivable roads (indicative) | **51.3 km** | 30.3 to 62.1 km |
| Potentially exposed all mapped roads (indicative) | **115.7 km** | 69.9 to 132.9 km |

Sample check on the 36 validation points (section 4.4): 11 correctly detected, 1 false positive, 3 missed,
13 correctly non-flooded, 8 uncertain (sum 36). These are sample counts, not area-wide accuracy.

> **Interpretation rule.** An asset inside the mapped footprint is *potentially exposed*. This does not
> establish confirmed damage, road closure or the presence of people.

---

## 1. Team name and selected challenge

- **Team:** `TODO team name`
- **Challenge:** Challenge 1, Flood Impact Analysis: Flood Extent and Exposed Assets (Sardoba dam breach, Syrdarya Region).
- **Product:** FloodScope Sardoba.

## 2. Team members and roles

| Member | Role |
|---|---|
| `TODO name` | `TODO role, for example SAR method and validation` |
| `TODO name` | `TODO role, for example GIS exposure and outputs` |
| `TODO name` | `TODO role, for example dashboard and demo` |
| `TODO name` | `TODO role, for example pitch, video and documentation` |

## 3. Project description and proposed solution

After a flood, response teams need to know where the water is and which roads and fields to check first,
before ground reports arrive. FloodScope turns one pre-event and one post-event Sentinel-1 scene into:

- a flood map with three confidence tiers (high, medium, uncertain) instead of a single yes/no answer;
- the four required exposure numbers, with a per-class road breakdown;
- 15 ranked locations to inspect first, each with a written reason and a transparent score;
- a browser dashboard to inspect the evidence: before/after SAR swipe, per-point validation inspector,
  three sensitivity modes and one-click exports;
- a field verification pack for inspectors using Galileo HAS and OSNMA receivers.

Users: emergency management, regional authorities, water-management bodies, road managers and
agricultural organisations.

### 3.1 Results

Baseline = high + medium tiers. Full tables are in `outputs/`.

| Metric | Value | Note |
|---|---|---|
| Likely newly flooded area | 14,043.4 ha | 16% of the 87,612.5 ha pilot area; 8,721 ha of it is high-confidence |
| Potentially exposed cropland | 7,769.9 ha | WorldCover 2020 class 40 |
| Potentially exposed drivable roads | 51.26 km | indicative, OSM postdates May 2020 |
| Potentially exposed all mapped roads | 115.73 km | indicative |
| Built-up land inside the footprint | 94.4 ha | 587.8 ha within 200 m of it |

Exposed roads by class (baseline, clipped km): unclassified 29.70, trunk 8.49, residential 7.91,
secondary 3.51, living_street 0.96, tertiary 0.53, primary 0.11, trunk_link 0.05 (drivable, total 51.26);
track 56.63, service 7.42, path 0.40, footway 0.02 (not drivable). Tracks alone are 49% of the all-roads
total, which is why the drivable and all-roads figures are reported separately.

The priority list (`outputs/priority_locations.csv`) is led by the A373a trunk road corridor
(FL-001, FL-002, FL-005), where trunk road, cropland and settlement edges coincide.

## 4. Methodology and data sources

### 4.1 Data sources

Inputs used: Sentinel-1A IW GRD gamma0 RTC in dB, relative orbit 151 descending, 10 m.
Pre-event 2020-04-23 (`S1A_IW_GRDH_1SDV_20200423T012955_..._03BAF3_rtc`), post-event 2020-05-05
(`S1A_IW_GRDH_1SDV_20200505T012956_..._03C11E_rtc`). Permanent water from `permanent_water_mask.tif`
(JRC GSW occurrence >= 80% or WorldCover 2020 class 80). Cropland from `cropland_mask_2020.tif`
(WorldCover class 40). Roads from `osm_roads.gpkg`. No Sentinel-2 imagery is used for detection, so the
sample check is independent of the method.

| Layer | Source | Date | Resolution | Licence |
|---|---|---|---|---|
| SAR pre / post | Copernicus Sentinel-1A IW GRD, gamma0 RTC, VV + VH, orbit 151 descending | 2020-04-23 / 2020-05-05, 01:30 UTC | 10 m | Copernicus open data policy |
| Permanent water | EC JRC Global Surface Water occurrence + ESA WorldCover class 80 | 2020 | 30 m / 10 m | open, attribution |
| Cropland, built-up | ESA WorldCover 2020 v100, classes 40 and 50 | 2020 | 10 m | CC BY 4.0 |
| Roads | OpenStreetMap, clipped to the pilot boundary | current, postdates the event | vector | ODbL |
| Reference points | 10 development + 36 validation, from Sentinel-2 L2A | 2020-04-19 / 2020-05-04 | point | Copernicus |

Known gaps: one post-event scene only, four days after the breach; roads newer than the event; no DEM in the pack.

### 4.2 Method

All processing is on the supplied 10 m grid in **EPSG:32642 (WGS 84 / UTM 42N)**. The pipeline asserts the
CRS of every input. Areas are pixel counts times 0.01 ha, lengths are geometry lengths in metres.

1. **Speckle filter.** Lee MMSE filter, 5x5 window, ENL 4.4, applied in linear power to VV and VH of both
   dates. Lee keeps field edges while smoothing homogeneous areas, and it is fast and deterministic.
2. **Directional change.** `d = post - pre` in dB for VV and VH. Only a *decrease* counts. Smooth open
   water reflects the radar pulse away from the sensor (specular reflection), so new water turns dark.
3. **Reservoir drawdown guard.** `permanent_water_mask == 1` is excluded. In addition, the drained
   reservoir margin became brighter after the breach, so the directional rule cannot flag it. An absolute
   difference `|post - pre|` would count it as flooding.
4. **Three confidence tiers.**

   | Tier | Rule | Counted in totals |
   |---|---|---|
   | high | dVV < -3 dB and dVH < -3 dB and VV post < -15 dB | yes |
   | medium | dVV < -3 dB or dVH < -3 dB, and surface is dark: VV post < -12.0 dB or VH post < -18.7 dB | yes |
   | uncertain | a 3 dB drop on a surface that is not dark, or a 2 to 3 dB drop on a dark surface | no (liberal mode only) |

5. **Clean-up.** Patches smaller than 0.5 ha (50 pixels, 8-connected) are removed and enclosed holes up to
   0.5 ha are filled. With a 50 m filter window, smaller patches are not reliably resolved.
6. **Exposure.** Flood AND cropland by pixel count. Roads are intersected with the flood polygons and only
   the **clipped length inside the footprint** is summed, per OSM highway class. Drivable total uses
   `is_drivable == True`; `service`, `track`, `path`, `footway` and `construction` appear in the breakdown
   and the all-roads total only. Built-up land (WorldCover class 50) inside or within 200 m of the
   footprint is reported as settlement-edge context.
7. **Priority engine.** A 1 km screening grid with
   `score = 0.35 ROAD + 0.30 CROPLAND + 0.25 SETTLEMENT + 0.10 AUDIT`, where ROAD is class-weighted exposed
   km (trunk 1.0 down to track 0.1), CROPLAND is flooded cropland ha, SETTLEMENT is built-up ha within
   200 m of the flood, AUDIT is uncertain-tier ha. Each term is divided by the 95th percentile of non-zero
   cells and capped at 1. The top 12 cells are chosen with a 2 km minimum spacing. Three more locations are
   reserved for high-impact uncertain zones, where a field check is most informative.

**How the parameters were chosen (no-tuning rule).** Only SAR physics, label-free scene statistics and the
10 development points were used. `scripts/tune_on_dev.py` reproduces the evidence:

- At the dev points, detected flooded sites show dVV from -3.3 to -7.7 dB and VV post of -16.4 dB or darker.
  Non-flooded sites show dVV of -1.5 dB or higher and VV post of -7.6 dB or brighter. A -3 dB change
  threshold (a halving of backscattered power) sits 1.5 dB below the nearest non-flooded dev point. The
  -15 dB open-water limit sits between the two groups.
- The dark limits (-12.0 dB VV, -18.7 dB VH) are not hand-set. They are the Otsu split of the post-event
  scene histogram, computed at run time without any labels.
- The filter window and minimum patch size follow from the filter footprint, not from any label.
- One flooded dev point (DEV-02) shows no SAR decrease at all. We accepted that miss instead of loosening
  the rule, because any threshold that catches it would also flag non-flooded dev points.

The 36 validation points were evaluated once, after these values were frozen. Nothing was changed
afterwards.

### 4.3 Outputs and EU Space Programme use

| File in `outputs/` | Content | CRS |
|---|---|---|
| `summary_metrics.csv` | 4 required numbers + 5 diagnostic counts (template schema) | n/a |
| `exposed_roads_by_class.csv` | `highway`, `is_drivable`, `exposed_km` (+ mapped km, share) | n/a |
| `validation_results.csv` | 36 rows: `point_id`, `suggested_label`, `model_output`, `category` (+ dB values, notes) | n/a |
| `priority_locations.csv` / `.geojson` | 15 ranked locations (template schema + score components) | EPSG:4326 lat/lon |
| `new_flood_extent.gpkg` | flood polygons with `confidence` and `area_ha` | EPSG:32642 |
| `exposed_roads.gpkg` | clipped road segments with class and `exposed_km` | EPSG:32642 |
| `exposed_cropland.tif` | binary raster, 1 = flooded cropland | EPSG:32642 |
| `flood_confidence.tif`, `uncertain_zone.gpkg` | tier raster (1 high, 2 medium, 3 uncertain) and uncertain polygons | EPSG:32642 |
| `sensitivity_metrics.csv` | all metrics for conservative, baseline and liberal modes | n/a |
| `field_verification_pack_galileo.geojson` | field tasks with Galileo HAS / OSNMA record fields | EPSG:4326 |
| `dev_points_check.csv`, `dev_tuning_evidence.csv` | development-point results and threshold evidence | n/a |
| `run_provenance.json` | scene IDs, dates, CRS, thresholds, all parameters | n/a |

The run is deterministic: no random numbers, no model weights, no network access.

**EU Space Programme use.** Copernicus Sentinel-1 (detection), Sentinel-2 (independent reference labels in
the pack), ESA WorldCover 2020 and EC JRC Global Surface Water. Galileo: Uzbekistan lies outside the EGNOS
footprint, so the field pack asks inspectors to log a Galileo HAS-corrected and OSNMA-authenticated
position with each observation. The pack defines the record schema. It does not implement OSNMA, which
runs in the receiver.

Attribution: contains modified Copernicus Sentinel data [2020]. ESA WorldCover project 2020 (CC BY 4.0).
EC JRC / Google Global Surface Water (Pekel et al., 2016). Roads (c) OpenStreetMap contributors (ODbL).
Map rendering: MapLibre GL JS (BSD-3-Clause).

### 4.4 Validation, error analysis and limitations

| Diagnostic category | Reference | Map | Count | Examples and notes |
|---|---|---|---|---|
| Correctly detected flooding | flooded | flooded | 11 | VAL-01 (dVV -9.9 dB, VV post -17.4 dB), VAL-12 (dVV -11.2 dB). 9 high tier, 2 medium tier (VAL-10, VAL-13) |
| False positives | non-flooded | flooded | 1 | VAL-20: dVV -5.1 dB but dVH +0.5 dB, VV post -12.7 dB. VV-only drop on cropland, medium tier |
| Missed flooding | flooded | non-flooded | 3 | VAL-04 (dVV +5.0 dB), VAL-06 (+1.1 dB), VAL-07 (+0.1 dB): no backscatter decrease at all on 5 May |
| Correctly non-flooded | non-flooded | non-flooded | 13 | VAL-15 to VAL-19, VAL-21 to VAL-28 |
| Uncertain cases | uncertain | any | 8 | VAL-29 to VAL-36. Map says flooded for VAL-31 (medium tier), uncertain tier for VAL-34, non-flooded for the rest |
| **Total** | | | **36** | |

Per-point backscatter values and notes are in `outputs/validation_results.csv` and in the dashboard
inspector. The explanations below are hypotheses consistent with the signal, not confirmed causes.

- **The three misses share one signature:** backscatter did not drop, or rose. The likely causes are water
  that receded or infiltrated between the 4 May optical reference and the 5 May radar pass, or shallow
  water under emergent crops or roughened by wind, which keeps backscatter high. No decrease-based rule can
  recover these points, and they are not in the uncertain tier either.
- **The false positive** has a VV drop without a VH drop on a moderately dark surface. This fits a
  flood-irrigated or freshly smoothed wet field, or water that arrived after the optical image. It is in the
  medium tier, so the conservative mode excludes it.
- **The medium tier contains many field-shaped patches** south and west of the main plume. May irrigation
  of cotton and wheat is a known source of wet-soil false detections here. The high tier (8,721 ha) is the
  defensible lower bound and the baseline (14,043 ha) likely includes some irrigated parcels.

Limitations:

- 36 points describe the checked sample only. They are not an area-wide accuracy estimate.
- The optical reference is from 4 May and the SAR image from 5 May. Water may have spread or receded.
- 5 May is four days after the breach, not necessarily the peak extent at every location.
- Flooding under vegetation and next to buildings is under-detected (double bounce raises backscatter).
- Smooth dry surfaces such as asphalt or bare smooth soil are dark in SAR, but they are dark on both dates,
  so the change rule mostly ignores them.
- OSM geometry postdates May 2020. Road totals are indicative, and a road inside the footprint is not a
  confirmed closure (embankments can stand above the water).
- WorldCover cropland is a 2020 annual map and does not say what was planted on 5 May.
- No DEM or HAND filter is applied. The plain is flat, so radar shadow is not expected, but a HAND filter
  could remove some elevated false detections.
- Thresholds are tuned for this scene pair. Another event needs the dev-point step repeated.

## 5. Software dependencies and installation

Python 3.11 or newer (tested on 3.13, Windows 11). No GPU, no cloud account, no internet at run time.
Dependencies are pinned in `requirements.txt`: numpy, scipy, pandas, rasterio, geopandas, pyogrio, shapely,
pyproj, scikit-image, pillow. The dashboard is static HTML with MapLibre GL JS stored in `dashboard/vendor/`.

**Install**

```
python -m venv .venv
.venv\Scripts\activate            # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
```

**Data pack (not in this repository).** Download `uzspace_ch1_sardoba_flood_pack.zip` (about 88 MB) from
the Challenge 1 Local Data Pack folder (also distributed via hackathon.uzspace.uz) and unzip it so that
this path exists:

```
data/uzspace_ch1_sardoba_flood_pack/02_sar/s1a_pre_20200423_vv_db.tif
```

`data/` is in `.gitignore`. A different location works with `--pack <folder>` or the `SARDOBA_PACK`
environment variable.

## 6. Running the prototype and reproducing the results

**Run**

```
python run_pipeline.py            # writes outputs/ and dashboard/data/
python scripts/tune_on_dev.py     # optional: prints the dev-point evidence for the thresholds
python -m http.server 8000        # then open http://localhost:8000/dashboard/
```

`run_pipeline.py` prints the four required numbers and the 36-point sample check, and rewrites every file
in `outputs/` and `dashboard/data/`. A fresh virtual environment built from `requirements.txt` reproduces the
committed CSV files byte for byte.

In the dashboard, the five buttons under the map walk through the whole flow: compare before and after,
see the range, open the top place, check the evidence, export the list.

Repository layout:

```
run_pipeline.py            single entry point
floodscope/config.py       every path, threshold and weight
floodscope/sar.py          Lee filter, directional dual-pol detection, tiers, clean-up
floodscope/exposure.py     AOI mask, polygonisation, road clipping, metrics (EPSG:32642)
floodscope/validation.py   36-point sample check, 5 exclusive categories
floodscope/priority.py     multi-criteria priority engine, Galileo field pack
floodscope/webexport.py    display layers for the dashboard
scripts/tune_on_dev.py     threshold evidence from the 10 development points
dashboard/                 static web app (MapLibre GL JS, no build step, works offline)
outputs/                   deliverables
```

## 7. Disclosure of significant AI-assisted components

**AI use.** The Python pipeline, the dashboard and this README were written with an AI coding assistant
(Claude Code, Anthropic) working directly on the data pack under the team's direction. The AI proposed the
filter, the tier rules and the scoring formula and produced the code. No AI or machine-learning model runs
inside the pipeline: detection is a transparent, rule-based change detection.

**Team contribution.** `TODO team: replace this paragraph with what you did yourselves before submitting.`
Examples to state only if true: choosing the challenge and the confidence-tier design, reviewing each
threshold against the dev points, checking the map against the SAR imagery in QGIS, auditing the false
positive and the three misses, checking priority locations on imagery, testing the pipeline on a second
machine, preparing the video and slides.

**Open-source building blocks.** numpy, scipy, rasterio, geopandas, shapely, pyproj, scikit-image (Otsu
threshold only), pillow, MapLibre GL JS. The Lee filter, the tier logic, the road clipping, the validation
categorisation and the priority engine are implemented in this repository, not copied from another project.
