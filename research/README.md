# research/: Phase B (offline, CPU, personal data only)

Nothing here runs in production or changes the dashboard. The exported data and
the reports contain health data, so they are written to the private captures
folder (`~/Projects/health-dashboard-captures/phase-b/`), never to this repo.

```bash
python3 -m venv research/.venv && research/.venv/bin/pip install -r research/requirements.txt
# 1. Export (read-only) against the live database:
railway run --service Postgres sh -c 'PUB="$DATABASE_PUBLIC_URL" railway run --service web sh -c "DATABASE_URL=\"\$PUB\" node research/export_daily.mjs"'
# 2. Analyses
D=~/Projects/health-dashboard-captures/phase-b
research/.venv/bin/python research/feature_audit.py $D/data $D/reports/b2-feature-audit.md
research/.venv/bin/python research/baselines.py     $D/data $D/reports/b3-baselines.md
research/.venv/bin/python research/fatigue_model.py $D/data $D/reports/b4-fatigue-model.md
```

| File | Step |
|---|---|
| `REGISTER.md` | B1: sources, licences, what's verified |
| `export_daily.mjs` | B2: one row per day of every stored signal |
| `features.py` | B2: feature dictionary (units, source, origin) and the signals we don't have |
| `feature_audit.py` | B2: coverage, missingness, ranges, device and drift |
| `baselines.py` | B3: NightSignal port, robust rolling baselines, Isolation Forest |
| `fatigue_model.py` | B4/B6: next-night HRV/HR, rolling-origin backtest against simple baselines |
