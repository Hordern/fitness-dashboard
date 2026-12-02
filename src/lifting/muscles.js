// The main muscle each exercise trains, for weekly sets per muscle. Neither
// JEFIT nor the lifting plan records this, so it's set here by hand: one
// primary muscle per exercise (close-grip bench and dips count as triceps).
// Keyed by plan exercise name and by JEFIT name, lower case. An exercise not
// listed counts as "Other" and is named, never guessed.

export const MUSCLES = {
  // Legs
  "leg press, deep controlled rom": "Quads",
  "leg press": "Quads",
  "leg extension, knee permitting": "Quads",
  "leg extension": "Quads",
  "barbell rdl": "Hamstrings",
  "seated leg curl": "Hamstrings",
  "calf raise": "Calves",
  // Back
  "db incline bench-supported row": "Back",
  "weighted neutral-grip chin-up": "Back",
  "machine seated row": "Back",
  "overhand bent-over row": "Back",
  "underhand pulldown": "Back",
  "rear-delt pc-deck row": "Rear delts",
  "face pull": "Rear delts",
  // Chest
  "db incline press": "Chest",
  "machine bench press": "Chest",
  "machine fly": "Chest",
  // Arms
  "close-grip bench": "Triceps",
  "v-bar pushdown": "Triceps",
  "overhead extension": "Triceps",
  "dips": "Triceps",
  "preacher curl": "Biceps",
  "db hammer curl": "Biceps",
  "incline db curl": "Biceps",
  "cable curl": "Biceps",
  // Shoulders
  "cable lateral raise": "Side delts",
  "machine shoulder press": "Front delts",
};

export const muscleOf = (name) => MUSCLES[String(name ?? "").trim().toLowerCase()] ?? null;

// Secondary muscles: worked meaningfully but not the target. Each working set
// counts as SECONDARY_WEIGHT of a set for them. That fraction is an estimate,
// a common convention rather than a measurement, and is shown as one. Side
// delts get no pressing credit; pressing works the front delts.
export const SECONDARY_WEIGHT = 0.5;
export const SECONDARY = {
  "close-grip bench": ["Chest", "Front delts"],
  "dips": ["Chest", "Front delts"],
  "db incline press": ["Front delts", "Triceps"],
  "machine bench press": ["Front delts", "Triceps"],
  "machine shoulder press": ["Triceps"],
  "weighted neutral-grip chin-up": ["Biceps"],
  "underhand pulldown": ["Biceps"],
  "db incline bench-supported row": ["Rear delts", "Biceps"],
  "machine seated row": ["Rear delts", "Biceps"],
  "overhand bent-over row": ["Rear delts", "Biceps"],
  "barbell rdl": ["Glutes", "Back"],
  "leg press, deep controlled rom": ["Glutes"],
  "leg press": ["Glutes"],
};
export const secondaryOf = (name) => SECONDARY[String(name ?? "").trim().toLowerCase()] ?? [];
