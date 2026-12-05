# Pitch, video and live-demo notes

All numbers below come from `outputs/`. Re-check them if the pipeline is re-run.

## Official rules from the organisers' pitch training (5 Dec)

- **Stage 1 (5 min strict):** 0:00-3:00 pre-recorded MVP video played from the team leader's laptop, 3:00-5:00 jury Q&A. Experts read GitHub, README and code at the same time. Top 10 advance.
- **Stage 2 (7 min strict):** 0:00-1:15 hook and method, 1:15-3:45 the same MVP video, 3:45-5:00 results and team, 5:00-7:00 Q&A with a mandatory live MVP demo.
- **Video:** real prototype only (static slide walkthroughs are not accepted), one end-to-end user flow, clear English voiceover that explains value and not clicks, no music, no loading waits, local MP4, 3:00 hard cap, aim for 2:15-2:45.
- **Slides (max 10):** 70% visuals / 30% text, body 14 pt or larger, one font, dark clean contrast, exact units, every map labelled with sensor, date and CRS.
- **Delivery:** 1-2 voices, rehearse with a timer 3+ times under 5:00, face the jury, one teammate runs the live MVP while another speaks.
- **Submission before Sun 12:00:** GitHub URL on hackathon.uzspace.uz (Telegram only if the platform is down), deck to Google Drive, video on the team leader's laptop. The deck may be improved until 16:20 (PowerPoint or Google Slides with embedded video).
- **README:** the 7 required headings. "9-10 benchmark": an expert can install and run the solution from README alone. Check the repo is public in an incognito window.

## 10 slides (official order)

1. **Title and one-liner.** FloodScope Sardoba, team, Challenge 1. "Where the water is, what is exposed, where to check first."
2. **Problem and end user.** Emergency, water, road and agriculture teams. Ground reports are slow and partial.
3. **Data and provenance.** Sentinel-1A VV+VH, 23 Apr and 5 May 2020, 10 m, EPSG:32642; JRC + WorldCover water; WorldCover cropland; OSM roads (newer than the event). Before/after image.
4. **Method and pipeline.** Lee 5x5, directional decrease below -3 dB, permanent water removed, three confidence tiers, 0.5 ha minimum patch. Why not an absolute difference: the drained reservoir margin got brighter.
5. **Working prototype.** The video.
6. **Results and key metrics.** 14,043 ha (8,721 to 16,272), 7,770 ha cropland, 51.3 km drivable, 115.7 km all roads (indicative). Top priority: A373a trunk corridor.
7. **Quantitative validation.** 11 / 1 / 3 / 13 / 8 = 36. Tuned on 10 development points only.
8. **Honest limitations.** One-day optical/SAR gap, four days after breach, irrigated fields in the medium tier, vegetation and buildings, road map date, sample is not accuracy.
9. **Reproducibility and AI.** One command, about 45 s, deterministic, public GitHub. AI disclosure.
10. **Team and next steps.** Who built what. Pilot path: HAND filter, multi-date baseline, comparison with CEMS GFM, Galileo HAS/OSNMA field checks.

## 3-minute video shot list (Stage 1, no live demo)

| Time | Show | Say |
|---|---|---|
| 0:00 | Title + full map | Event, dates, what the tool answers |
| 0:20 | Swipe slider across the plume | 23 April vs 5 May, dark = new water |
| 0:50 | Change RGB, then reservoir | Red = drop. Reservoir margin got brighter and permanent water is excluded |
| 1:15 | Flood layer, mode buttons | Three tiers, baseline vs conservative vs liberal |
| 1:40 | KPI tiles + roads table | Four numbers, drivable vs all roads, indicative |
| 2:05 | Sample check tab, click VAL-20 and VAL-04 | 36 points, 5 categories, why these two fail |
| 2:30 | Priority tab, click FL-001 | Formula, reason text, confidence |
| 2:45 | Export tab + terminal `python run_pipeline.py` | One command, GitHub outputs |

## 60-second live demo path (Stage 2, inside Q&A)

Use the five buttons under the map, in order (about 10 s each, one teammate clicks while another speaks):

1. **Compare before / after**: the swipe handle moves across the plume.
2. **See the range**: lower bound, upper bound, back to reported. The numbers change.
3. **Open the top place**: fly to FL-001, read the reason.
4. **Check the evidence**: the one false alarm (VAL-20), bar chart, "VV dropped, VH did not".
5. **Export the list**: CSV with 15 places. Mention the Galileo field pack in the Download tab.

Have `python -m http.server 8000` already running and the page loaded. The dashboard needs no internet
(only the optional OSM base map does).

## Likely questions

- **Why -3 dB?** Halving of power. At the dev points flooded sites drop 3.3 to 7.7 dB and non-flooded sites
  stay above -1.5 dB. See `scripts/tune_on_dev.py`.
- **Why not an absolute difference?** Reservoir drawdown raises backscatter on the drained margin.
- **Why VV and VH?** VV is most sensitive to open water. VH drops when the volume scattering of crops is
  replaced by water. Agreement of both is stronger evidence, and a VV-only drop is typical of wet smooth soil.
- **Why Lee, why 5x5?** Edge-preserving, deterministic, fast. 50 m is below typical field size here.
- **Is 14,043 ha the true flooded area?** No. It is the likely extent on 5 May inside the pilot boundary,
  with 8,721 ha high-confidence. The medium tier probably includes irrigated fields.
- **Accuracy?** We do not claim one. 36 points are a diagnostic sample.
- **Did you tune on validation points?** No. Parameters were frozen from the dev points, then validation ran once.
- **Where was AI used?** See README section 7. Be ready to explain any line of `floodscope/sar.py`.
- **How was the 8,721 to 16,272 ha range built?** It is the same detector read at three evidence levels:
  high tier only (conservative), high plus medium (baseline), and all three tiers (liberal). It is a spread
  from our own rules, not a statistical confidence interval.
- **Why does the headline include the medium tier?** The brief asks for the likely newly flooded area, and a
  one-polarisation drop on a dark surface is likely flooding in this scene. The high tier alone (8,721 ha) is
  the lower bound, and we show it next to the baseline.
- **What does the sweep show?** Changing the strong-drop threshold from -2.5 to -4.0 dB moves the flooded area
  from +6.2% to -12.8%, while the filter window (3 to 7 px) and minimum patch (25 to 100 px) move it by
  3.2% or less. The headline depends noticeably on the -3 dB choice (`outputs/threshold_sweep.csv`).
- **Why do 36 points give no accuracy figure?** The points are a small checked sample: 11 of 14 flooded
  points were detected (95% Wilson interval 52% to 92%) and 1 of 14 non-flooded points was flagged (1% to
  31%). Those intervals are wide, and they describe the sample only, not the whole area.
- **Is 5 May the peak extent?** We do not know. 5 May is four days after the breach and the only post-event
  scene we used, so water may have spread or receded at some places.
- **Do you miss flooding near buildings and vegetation?** Probably in part. Double bounce from walls and
  emergent plants raises backscatter, so a decrease-based rule under-detects there. The three missed
  validation points show no backscatter decrease at all.
- **Why those priority weights?** They are a judgement that puts road access first (0.35), then cropland
  (0.30), settlement edges (0.25) and uncertain zones (0.10). They were not fitted to data, and the score
  components are published so a user can re-weight them.
- **What did you not compare with?** We did not compare with Copernicus GFM or UN-SPIDER flood products in the
  24 hours. That comparison is the first next step.
