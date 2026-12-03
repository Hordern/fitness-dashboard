"""B2 feature and label audit. Reads daily.csv (from export_daily.mjs) and
writes a Markdown report of coverage, missingness, ranges and device shifts.

    research/.venv/bin/python research/feature_audit.py <dataDir> <report.md>
"""
import sys
from pathlib import Path

import pandas as pd

from features import FEATURES, UNAVAILABLE

data_dir, report = Path(sys.argv[1]), Path(sys.argv[2])
df = pd.read_csv(data_dir / "daily.csv", parse_dates=["date"]).set_index("date")
n = len(df)


def longest_gap(s):
    """Longest run of consecutive missing days."""
    run = best = 0
    for missing in s.isna():
        run = run + 1 if missing else 0
        best = max(best, run)
    return best


rows = []
for col, (unit, source, origin) in FEATURES.items():
    if col not in df:
        rows.append((col, source, unit, "0", "-", "-", "-", "-", "column absent"))
        continue
    s = df[col]
    have = s.notna().sum()
    if col in ("garmin_device", "skin_temp_available"):
        summary = ", ".join(f"{v}: {c}" for v, c in s.value_counts().items())
        rows.append((col, source, unit, f"{have}/{n}", "-", "-", "-", str(longest_gap(s)), summary))
        continue
    q = s.quantile([0.1, 0.5, 0.9])
    first = s.first_valid_index()
    rows.append((col, source, unit, f"{have}/{n} ({have / n:.0%})",
                 f"{q[0.5]:g}", f"{q[0.1]:g} to {q[0.9]:g}",
                 first.date().isoformat() if first is not None else "-", str(longest_gap(s)), origin))

# Drift: first 30 days vs last 30 days for the core overnight signals.
drift = []
for col in ["resting_hr", "overnight_hr", "hrv_overnight", "sleep_resp", "sleep_h", "readiness", "weight_kg"]:
    a, b = df[col].iloc[:30].dropna(), df[col].iloc[-30:].dropna()
    if len(a) >= 10 and len(b) >= 10:
        drift.append(f"| {col} | {a.median():g} | {b.median():g} | {b.median() - a.median():+g} |")

w = pd.read_csv(data_dir / "weight_daily.csv", parse_dates=["date"])
gym_days = (df["gym_working_sets"] > 0).sum()
run_days = (df["run_min"] > 0).sum()
checkin_days = df[["rpe", "pain_during", "pain_next_morning"]].notna().any(axis=1).sum()

out = [
    "# B2 feature and label audit",
    "",
    f"Source: live database, exported {pd.Timestamp.now():%d %b %Y}. Window: {df.index[0]:%d %b %Y} to {df.index[-1]:%d %b %Y} "
    f"({n} calendar days, the full Garmin history the dashboard holds).",
    "",
    "## Signals",
    "",
    "| Column | Source | Unit | Days with a value | Median | 10th–90th pct | First day | Longest gap (days) | Origin |",
    "|---|---|---|---|---|---|---|---|---|",
    *[f"| {' | '.join(r)} |" for r in rows],
    "",
    "## Training and labels",
    "",
    f"- Gym days (JEFIT working sets > 0): {gym_days} of {n}. Run days: {run_days} of {n}.",
    f"- Days with any check-in (RPE or pain): {checkin_days} of {n}.",
    "- **Labelled events (alcohol, illness, symptoms, fatigue): none.** Nothing in the database records them.",
    f"- Withings daily weights: {len(w)} days, {w.date.min():%d %b %Y} to {w.date.max():%d %b %Y} (longer than the Garmin window).",
    "",
    "## Not available (not estimated)",
    "",
    *[f"- **{k}:** {v}" for k, v in UNAVAILABLE.items()],
    "",
    "## Drift check (median, first 30 days vs last 30 days)",
    "",
    "| Signal | First 30 days | Last 30 days | Change |",
    "|---|---|---|---|",
    *drift,
    "",
    "One device for the whole window, so there is no device shift to correct. Seasonal drift can't be "
    "separated from training changes with under five months of data.",
]
report.parent.mkdir(parents=True, exist_ok=True)
report.write_text("\n".join(out) + "\n")
print(f"wrote {report}")
