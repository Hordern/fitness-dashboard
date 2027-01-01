# Phase B research register (B1)

Version 1, 3 Dec 2026. Each entry records what has actually been checked; nothing
is assumed.

**Decision (3 Dec 2026):** external datasets are out of scope for now. Phase B
uses personal data only: the plan's fallback, "continue only with permitted
personal descriptive analysis". So no data-use agreements are requested and no
dataset money is spent. External sources are listed below as method references.

| # | Source | What it is | Licence / terms (checked) | Population, device, signal | Used for | Status |
|---|---|---|---|---|---|---|
| R1 | [StanfordBioinformatics/wearable-infection](https://github.com/StanfordBioinformatics/wearable-infection) | NightSignal and Isolation Forest code for real-time infection alerts | **Code:** Apache-2.0 (LICENSE file, read 3 Dec). **Sample CSVs:** no data terms stated in the README. A code licence doesn't grant data rights. | Fitbit and Apple Watch. Overnight HR 00:00–06:59 with zero steps. | NightSignal method ported to `baselines.py` (thresholds +3/+4 bpm, 2 consecutive nights, expanding median) | Method reproduced on personal data. **Sample data not downloaded or used.** |
| R2 | Illness study, PMC8799466 | The peer-reviewed study behind R1 | Not read yet | Not checked | Context for R1 only | Unverified lead |
| R3 | WHOOP alcohol paper, PLOS Digital Health, doi 10.1371/journal.pdig.0001284 | Published effects of alcohol on wearable signals | Not read. Raw data not requested. | Not checked (WHOOP device) | Hypotheses only, never labels | Unverified lead |

## Limits that apply to every method here

- NightSignal was evaluated for pre-symptomatic COVID-19 on Fitbit and Apple Watch. Its thresholds aren't validated for Garmin or for other causes.
- Garmin's overnight HR samples replace the zero-step filter. The input is close to NightSignal's but not identical.
- Published effect sizes describe groups. They can't stand in for labelled personal records.
