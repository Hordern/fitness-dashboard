"""B4 candidate 4 (training fatigue): predict tomorrow's overnight HRV and
overnight HR from today's values, training load and sleep. This is the only B4
candidate that needs no labelled events.

Evaluation (B6): a rolling-origin backtest. For each test day the model is
refitted on every earlier day only (preprocessing included), then predicts that
day. It is compared with three simple baselines. A model only earns its place if
it beats the best baseline by more than the uncertainty.

Leakage guard: the features for night t+1 use only what is known by the
evening of day t. Tonight's sleep belongs to the target night, so it is not used.

    research/.venv/bin/python research/fatigue_model.py <dataDir> <report.md>
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

data_dir, report = Path(sys.argv[1]), Path(sys.argv[2])
df = pd.read_csv(data_dir / "daily.csv", parse_dates=["date"]).set_index("date")

FIRST_TEST = 60  # days of history before the first prediction
TARGETS = {"hrv_overnight": "ms", "overnight_hr": "bpm"}
LOAD = ["acute_load", "activity_load", "gym_working_volume_kg", "gym_working_sets", "run_min", "steps", "vigorous_min"]
# Garmin's day_stress covers the whole calendar day (it includes the first hours
# of the night being predicted, and it is derived from HRV), and body_battery_low
# usually falls at bedtime, so both would leak the target night. Neither is used.
RECOVERY = ["sleep_h", "sleep_score", "sleep_stress"]


def features(target: str) -> pd.DataFrame:
    y = df[target]
    X = pd.DataFrame({
        "today": y,
        "mean_7d": y.rolling(7, min_periods=5).mean(),
        "median_28d": y.rolling(28, min_periods=14).median(),
        **{c: df[c] for c in LOAD + RECOVERY},
        "load_3d": df.activity_load.rolling(3, min_periods=1).sum(),
        "gym_volume_3d": df.gym_working_volume_kg.rolling(3, min_periods=1).sum(),
    })
    return X


def block_bootstrap_ci(diff: np.ndarray, block=7, n=2000, seed=0):
    """95% CI for the mean of a daily series, resampling 7-day blocks (days aren't independent)."""
    rng = np.random.default_rng(seed)
    k = int(np.ceil(len(diff) / block))
    starts = np.arange(len(diff) - block + 1)
    means = [np.concatenate([diff[s:s + block] for s in rng.choice(starts, k)])[:len(diff)].mean() for _ in range(n)]
    return np.percentile(means, [2.5, 97.5])


lines = [
    "# B4 candidate 4: next-night recovery from load and sleep",
    "",
    f"Data: {len(df)} days ({df.index[0]:%d %b %Y} to {df.index[-1]:%d %b %Y}). Rolling-origin backtest: the first "
    f"prediction comes after {FIRST_TEST} days of history; every prediction uses a model refitted on earlier days only.",
    "",
]

for target, unit in TARGETS.items():
    X, y_next = features(target), df[target].shift(-1)
    data = X.assign(y=y_next).dropna()
    preds = {k: [] for k in ["Persistence (tonight = last night)", "7-day mean", "28-day median", "Ridge regression", "Gradient boosting"]}
    actual, idx = [], []
    for i in range(FIRST_TEST, len(data)):
        train, test = data.iloc[:i], data.iloc[[i]]
        Xtr, ytr, Xte = train.drop(columns="y"), train.y, test.drop(columns="y")
        ridge = make_pipeline(StandardScaler(), Ridge(alpha=10.0)).fit(Xtr, ytr)
        gbr = HistGradientBoostingRegressor(max_depth=2, max_iter=100, learning_rate=0.05, min_samples_leaf=10, random_state=0).fit(Xtr, ytr)
        preds["Persistence (tonight = last night)"].append(test.today.iloc[0])
        preds["7-day mean"].append(test.mean_7d.iloc[0])
        preds["28-day median"].append(test.median_28d.iloc[0])
        preds["Ridge regression"].append(ridge.predict(Xte)[0])
        preds["Gradient boosting"].append(gbr.predict(Xte)[0])
        actual.append(test.y.iloc[0])
        idx.append(test.index[0] + pd.Timedelta(days=1))
    actual = np.array(actual)
    err = {k: np.abs(np.array(v) - actual) for k, v in preds.items()}
    baselines = ["Persistence (tonight = last night)", "7-day mean", "28-day median"]
    best = min(baselines, key=lambda k: err[k].mean())

    lines += [
        f"## Tomorrow's {target.replace('_', ' ')} ({unit})",
        "",
        f"{len(actual)} test nights ({idx[0]:%d %b} to {idx[-1]:%d %b}).",
        "",
        f"| Method | MAE ({unit}) | vs best baseline ({best}), 95% CI |",
        "|---|---|---|",
    ]
    for k, e in err.items():
        if k == best:
            ci = "reference"
        else:
            lo, hi = block_bootstrap_ci(e - err[best])
            verdict = "better" if hi < 0 else "worse" if lo > 0 else "no clear difference"
            ci = f"{(e - err[best]).mean():+.2f} ({lo:+.2f} to {hi:+.2f}): {verdict}"
        lines.append(f"| {k} | {e.mean():.2f} | {ci} |")

    # Interpretability: the final ridge fit on all data, standardised coefficients.
    final = make_pipeline(StandardScaler(), Ridge(alpha=10.0)).fit(data.drop(columns="y"), data.y)
    coefs = pd.Series(final[-1].coef_, index=data.drop(columns="y").columns).sort_values(key=np.abs, ascending=False)
    lines += [
        "",
        f"Largest ridge weights (per 1 SD of the feature, in {unit}): "
        + ", ".join(f"{k} {v:+.2f}" for k, v in coefs.head(6).items()) + ".",
        "",
    ]

    # Unexplained nights: the ridge residual on the worse side, more than 2 SD.
    resid = actual - np.array(preds["Ridge regression"])
    worse = -resid if target == "hrv_overnight" else resid
    sd = 1.4826 * np.median(np.abs(resid - np.median(resid)))
    flagged = [(idx[i], actual[i], preds["Ridge regression"][i]) for i in np.where(worse > 2 * sd)[0]]
    lines += [
        f"Nights worse than predicted by more than 2 robust SDs ({2 * sd:.1f} {unit}): "
        + (", ".join(f"{d:%a %d %b} ({a:.0f} vs {p:.0f} predicted)" for d, a, p in flagged) or "none") + ".",
        "These are the 'unexplained' nights: load and sleep don't account for them.",
        "",
    ]

lines += [
    "## Reading the result",
    "",
    "- **The rule:** a model is worth using only if its 95% interval sits entirely below zero against the best simple baseline.",
    f"- **Small sample:** {len(df) - FIRST_TEST - 2} test nights, with no labelled events. Even a real improvement may not separate from noise yet.",
    "- **What's missing:** subjective fatigue and comparable strength performance (both B4 inputs) aren't recorded. Strength "
    "performance could be derived from JEFIT A/B comparisons in a later step.",
    "- **No diagnosis:** a night worse than predicted is a deviation, not a diagnosis of fatigue or overtraining.",
]
report.parent.mkdir(parents=True, exist_ok=True)
report.write_text("\n".join(lines) + "\n")
print(f"wrote {report}")
