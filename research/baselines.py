"""B3: anomaly baselines on personal data. Descriptive only: there are no
labelled events, so nothing here can be scored for accuracy.

1. NightSignal: a port of nightsignal.py (StanfordBioinformatics/wearable-infection,
   Apache-2.0). The nightly value is the integer mean overnight HR (00:00-06:59).
   The baseline is the median of all nightly values to date, including tonight.
   Two consecutive nights >= baseline+4 bpm is red; >= +3 bpm (not red) is yellow.
   Adaptation: Garmin's sleep HR samples replace the zero-step HR filter
   (we sleep through that window), so the input is close but not identical.
2. Robust personal baseline: the median and MAD of the previous W days only
   (W = 28, 60, 90), so tonight never sets its own baseline. A day is flagged
   when at least 2 of 4 signals (overnight HR up, HRV down, sleep respiration
   up, sleep stress up) deviate by 3 robust SDs, for 2 nights running.
3. Isolation Forest challenger on the same four signals, each standardised by
   its rolling baseline (contamination "auto", as in the Stanford repo's default).

    research/.venv/bin/python research/baselines.py <dataDir> <report.md>
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

data_dir, report = Path(sys.argv[1]), Path(sys.argv[2])
df = pd.read_csv(data_dir / "daily.csv", parse_dates=["date"]).set_index("date")

# Direction that counts as "worse" for each signal (+1 = higher is worse).
SIGNALS = {"overnight_hr": +1, "hrv_overnight": -1, "sleep_resp": +1, "sleep_stress": +1}
Z = 3.0  # robust SDs
MIN_HISTORY = 21  # days of history before a baseline is trusted
# Garmin reports these signals in whole units, so a quiet month can have a MAD of
# 0. The robust SD is floored at that resolution (1 unit) so that a change isn't
# divided by zero.
MIN_SD = 1.0


def consecutive(flags: pd.Series) -> pd.Series:
    """True on the second (and later) of consecutive flagged calendar days."""
    return flags & flags.shift(1, fill_value=False)


def nightsignal(hr: pd.Series):
    nightly = hr.dropna().astype(int)  # nightsignal.py stores int(mean)
    baseline = nightly.expanding().median().astype(int)  # int(statistics.median(...)), tonight included
    red_c, yellow_c = nightly >= baseline + 4, nightly >= baseline + 3
    red = consecutive(red_c)
    yellow = consecutive(yellow_c) & ~red
    return baseline, red, yellow


def robust_z(s: pd.Series, window: int) -> pd.Series:
    """(x - median) / (1.4826 * MAD) over the previous `window` days, tonight excluded."""
    prior = s.shift(1).rolling(window, min_periods=MIN_HISTORY)
    med = prior.median()
    mad = s.shift(1).rolling(window, min_periods=MIN_HISTORY).apply(lambda x: np.median(np.abs(x - np.median(x))), raw=True)
    return (s - med) / np.maximum(1.4826 * mad, MIN_SD)


def robust_flags(window: int):
    worse = pd.DataFrame({c: d * robust_z(df[c], window) for c, d in SIGNALS.items()})
    deviating = (worse >= Z).sum(axis=1)
    usable = worse.notna().sum(axis=1) >= 3
    flag = (deviating >= 2) & usable
    return worse, flag, consecutive(flag), usable


# NightSignal
base, red, yellow = nightsignal(df["overnight_hr"])

# Robust baselines at three windows
robust = {w: robust_flags(w) for w in (28, 60, 90)}

# Isolation Forest on rolling-standardised signals (28-day window)
worse28, _, _, usable28 = robust[28]
X = worse28[usable28].dropna()
iso = IsolationForest(contamination="auto", random_state=0).fit(X)
iso_flag = pd.Series(iso.predict(X) == -1, index=X.index).reindex(df.index, fill_value=False)
# Only "worse" directions count: an unusually good night isn't an alert.
iso_flag &= (worse28.max(axis=1) >= 2).fillna(False)

months = (df.index[-1] - df.index[0]).days / 30.44


def dates(s):
    d = s[s].index
    return ", ".join(x.strftime("%d %b") for x in d) or "none"


def per_month(s):
    return f"{s.sum() / months:.1f}"


lines = [
    "# B3 anomaly baselines (descriptive)",
    "",
    f"Data: {len(df)} nights, {df.index[0]:%d %b %Y} to {df.index[-1]:%d %b %Y}. **No labelled events exist**, so "
    "none of these methods can be scored for sensitivity, precision or lead time. The figures below are alert "
    "burden and agreement only.",
    "",
    "| Method | Alerts | Per month | Dates |",
    "|---|---|---|---|",
    f"| NightSignal red (2 nights ≥ +4 bpm) | {red.sum()} | {per_month(red)} | {dates(red)} |",
    f"| NightSignal yellow (2 nights ≥ +3 bpm) | {yellow.sum()} | {per_month(yellow)} | {dates(yellow)} |",
]
for w, (_, flag, persist, usable) in robust.items():
    lines.append(f"| Robust baseline, {w}-day window: single night | {flag.sum()} | {per_month(flag)} | {dates(flag)} |")
    lines.append(f"| Robust baseline, {w}-day window: 2 nights running | {persist.sum()} | {per_month(persist)} | {dates(persist)} |")
lines.append(f"| Isolation Forest (28-day standardised, worse side only) | {iso_flag.sum()} | {per_month(iso_flag)} | {dates(iso_flag)} |")

ns_any = red | yellow
r28 = robust[28][1]
lines += [
    "",
    "## Agreement",
    "",
    f"- NightSignal (red or yellow) and the 28-day robust single-night flag on the same or adjacent night: "
    f"{(ns_any & (r28 | r28.shift(1, fill_value=False) | r28.shift(-1, fill_value=False))).sum()} of {ns_any.sum()} NightSignal alerts.",
    f"- Isolation Forest and the 28-day robust flag on the same night: {(iso_flag & r28).sum()} of {iso_flag.sum()} Isolation Forest flags.",
    "",
    "## Baseline levels",
    "",
    f"- NightSignal baseline (expanding median overnight HR): {base.iloc[0]} bpm on the first night, {base.iloc[-1]} bpm now.",
    f"- Overnight HR: median {df.overnight_hr.median():.1f} bpm, robust SD {1.4826 * (df.overnight_hr - df.overnight_hr.median()).abs().median():.1f} bpm.",
    f"- HRV: median {df.hrv_overnight.median():.0f} ms, robust SD {1.4826 * (df.hrv_overnight - df.hrv_overnight.median()).abs().median():.1f} ms.",
    "",
    "## Flagged nights in detail (28-day robust baseline, robust SDs on the worse side)",
    "",
    "| Night | Overnight HR | HRV | Sleep resp. | Sleep stress | Garmin load the day before | Sleep (h) |",
    "|---|---|---|---|---|---|---|",
]
w28 = robust[28][0]
for d in r28[r28].index:
    z = w28.loc[d]
    lines.append(f"| {d:%a %d %b} | {df.overnight_hr[d]:.1f} ({z.overnight_hr:+.1f}) | {df.hrv_overnight[d]:.0f} ({z.hrv_overnight:+.1f}) | "
                 f"{df.sleep_resp[d]:.0f} ({z.sleep_resp:+.1f}) | {df.sleep_stress[d]:.0f} ({z.sleep_stress:+.1f}) | "
                 f"{df.activity_load.shift(1)[d]:.0f} | {df.sleep_h[d]:.1f} |")
flagged = r28 | robust[60][1] | robust[90][1] | red | yellow | iso_flag
by_day = flagged[flagged].index.day_name().value_counts()
lines += [
    "",
    f"Weekday of the flagged mornings (any method): {', '.join(f'{d} {c}' for d, c in by_day.items())}. "
    "This is a pattern in the dates only. Nothing recorded says what happened the night before.",
    "",
    "## Notes",
    "",
    "- Garmin reports respiration, stress and HRV in whole units. Sleep respiration sits at 12–13 breaths/min, so its MAD is "
    "often 0. The robust SD is floored at 1 unit so that a change isn't divided by zero.",
    "- The window can't be chosen by validation without labels. The table shows how alert counts move with the window instead.",
    "- NightSignal was designed and evaluated for pre-symptomatic COVID-19 with Fitbit and Apple Watch. Its thresholds "
    "aren't validated for Garmin or for other causes. Its results here are a reproduction of the method, not of its accuracy.",
]
report.parent.mkdir(parents=True, exist_ok=True)
report.write_text("\n".join(lines) + "\n")
print(f"wrote {report}")
