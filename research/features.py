"""Phase B feature dictionary: one entry per column of daily.csv
(research/export_daily.mjs). Units, source and where the value comes from.
Signals that Garmin, JEFIT or Withings don't give us are listed as
UNAVAILABLE. They are never estimated or invented."""

FEATURES = {
    # Garmin overnight and recovery (health_daily)
    "resting_hr":        ("bpm", "Garmin", "health_daily.resting_hr (Garmin's daily resting HR)"),
    "overnight_hr":      ("bpm", "Garmin", "mean of 2-min sleep HR samples 00:00-06:59 local (raw.sleep.sleepHeartRate); NightSignal-style input"),
    "sleep_avg_hr":      ("bpm", "Garmin", "raw.sleep.dailySleepDTO.avgHeartRate"),
    "hrv_overnight":     ("ms", "Garmin", "health_daily.hrv_last_night (overnight average HRV)"),
    "hrv_weekly_avg":    ("ms", "Garmin", "raw.hrv.hrvSummary.weeklyAvg"),
    "readiness":         ("score 0-100", "Garmin", "health_daily.readiness_score (Training Readiness)"),
    "acute_load":        ("Garmin load units", "Garmin", "health_daily.acute_load (7-day acute load)"),
    "sleep_score":       ("score 0-100", "Garmin", "health_daily.sleep_score"),
    "sleep_h":           ("hours", "Garmin", "health_daily.sleep_s / 3600"),
    "deep_h":            ("hours", "Garmin", "health_daily.deep_s / 3600"),
    "rem_h":             ("hours", "Garmin", "health_daily.rem_s / 3600"),
    "awake_h":           ("hours", "Garmin", "health_daily.awake_s / 3600"),
    "sleep_resp":        ("breaths/min", "Garmin", "raw.sleep.dailySleepDTO.averageRespirationValue"),
    "waking_resp":       ("breaths/min", "Garmin", "raw.summary.avgWakingRespirationValue"),
    "sleep_spo2":        ("%", "Garmin", "raw.sleep.dailySleepDTO.averageSpO2Value"),
    "sleep_stress":      ("Garmin stress 0-100", "Garmin", "raw.sleep.dailySleepDTO.avgSleepStress"),
    "day_stress":        ("Garmin stress 0-100", "Garmin", "raw.summary.averageStressLevel (negative = not measured, dropped)"),
    "body_battery_wake": ("0-100", "Garmin", "health_daily.body_battery_wake"),
    "body_battery_high": ("0-100", "Garmin", "health_daily.body_battery_high"),
    "body_battery_low":  ("0-100", "Garmin", "health_daily.body_battery_low"),
    "steps":             ("steps", "Garmin", "raw.summary.totalSteps"),
    "vigorous_min":      ("minutes", "Garmin", "raw.summary.vigorousIntensityMinutes"),
    "skin_temp_available": ("flag", "Garmin", "raw.sleep.skinTempDataExists"),
    "garmin_device":     ("id", "Garmin", "sleepNeed.deviceId / readiness.deviceId"),
    # Training (activities, gym_sessions); a day with no session is 0
    "activity_load":     ("Garmin load units", "Garmin", "sum of activities.raw.activityTrainingLoad that day"),
    "run_min":           ("minutes", "Garmin", "sum of run durations"),
    "run_km":            ("km", "Garmin", "sum of run distances"),
    "strength_min":      ("minutes", "Garmin", "sum of non-run (strength) activity durations"),
    "gym_working_sets":  ("sets", "JEFIT", "workoutTotals().working_sets (warm-ups and drop sets excluded)"),
    "gym_working_volume_kg": ("kg", "JEFIT", "workoutTotals().working_volume_kg"),
    # Body and subjective
    "weight_kg":         ("kg", "Withings", "daily mean of weigh-ins (local day)"),
    "weigh_ins":         ("count", "Withings", "weigh-ins that day"),
    "rpe":               ("1-10", "Check-in", "checkins.rpe"),
    "pain_during":       ("0-10", "Check-in", "checkins.pain_during"),
    "pain_next_morning": ("0-10", "Check-in", "checkins.pain_next_morning"),
}

UNAVAILABLE = {
    "skin temperature deviation": "Garmin reports skinTempDataExists = false on every night, so no skin temperature is stored. Why isn't known.",
    "alcohol events": "No event log exists. Needs the B5 check-in (a schema change, for approval).",
    "illness / symptom onset": "No event log exists. Needs the B5 check-in.",
    "perceived fatigue": "No field exists. The check-in table holds RPE and pain only, and is almost unused.",
    "travel, unusual stress": "No event log exists. Needs the B5 check-in.",
}
