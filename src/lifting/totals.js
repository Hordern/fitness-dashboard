// The one definition of a workout's sets and volume (feedback v1.2, QA-02).
// Every view uses it: the Gym card, frozen checks, the gym review's context,
// discovery. JEFIT tags each set "warm-up", "default" or "drop":
//   working sets   default sets with reps (warm-ups and drops excluded)
//   drop sets      extra work after a set, counted and weighed on their own
// "Volume" on its own always means working volume; drop volume is separate.

export const workingSets = (ex) => (ex.sets ?? []).filter((s) => s.type !== "warm-up" && s.type !== "drop" && s.reps > 0);
export const dropSets = (ex) => (ex.sets ?? []).filter((s) => s.type === "drop" && s.reps > 0);
export const setVolume = (sets) => sets.reduce((a, s) => a + (s.weight_kg ?? 0) * s.reps, 0);

export function workoutTotals(exercises = []) {
  const working = exercises.flatMap(workingSets), drops = exercises.flatMap(dropSets);
  const working_volume_kg = Math.round(setVolume(working));
  return {
    working_sets: working.length,
    working_reps: working.reduce((a, st) => a + st.reps, 0),
    working_volume_kg,
    drop_sets: drops.length,
    drop_volume_kg: Math.round(setVolume(drops)),
    volume_kg: working_volume_kg, // same as working_volume_kg, for older readers
  };
}
