/**
 * Deterministic dumbbell-only workout selector.
 *
 * This module is deliberately independent of the UI and storage layer. Callers pass the
 * existing exercise catalogue, recovery estimates and completed workout history; the
 * selector returns an explainable prescription without mutating history.
 */
import { fatigueOf } from './recovery.js'\nimport { musclesOf } from './muscles.js'\nimport { allExercises } from './exercises.js'\n\nconst DAY_MS = 86400000
const DEFAULTS = Object.freeze({
  durationMinutes: 35,
  sessionDays: [0, 1, 2, 3, 4, 5], // Sunday through Friday
  restDays: [6],
  maxExercises: 6,
  minExercises: 4,
  maxSetsPerExercise: 3,
  defaultReps: [10, 18],
  recoveryReady: 0.25,
  recoveryRecovering: 0.5,
})

const norm = value => String(value ?? '').trim().toLowerCase()
const list = value => Array.isArray(value) ? value : value == null ? [] : [value]
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback
const dateOf = value => {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}
const slugOf = value => norm(value).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

function exerciseMuscles(exercise) {
  const raw = exercise?.muscleWeights ? Object.keys(exercise.muscleWeights) : exercise?.muscles ?? exercise?.muscle ?? exercise?.primaryMuscles ?? exercise?.primaries ?? Object.keys(musclesOf(exercise))
  return list(raw).map(item => typeof item === 'string' ? item : item?.slug ?? item?.id ?? item?.name)
    .filter(Boolean).map(slugOf)
}

function isDumbbellOnly(exercise) {
  const equipment = list(exercise?.eq ?? exercise?.equipment ?? exercise?.equipmentType)
    .map(norm)
  if (!equipment.length) return false
  return equipment.some(item => item === 'dumbbell' || item === 'dumbbells' || item.includes('dumbbell'))
    && equipment.every(item => item === 'dumbbell' || item === 'dumbbells' || item.includes('dumbbell'))
}

function recoveryValue(recovery, muscle) {
  const value = recovery?.[muscle]
  if (typeof value === 'number') return Math.max(0, Math.min(1, value))
  if (value && typeof value === 'object') {
    if (Number.isFinite(Number(value.fatigue))) return Math.max(0, Math.min(1, Number(value.fatigue)))
    if (Number.isFinite(Number(value.value))) return Math.max(0, Math.min(1, Number(value.value)))
    const state = norm(value.state)
    if (state === 'fatigued') return 0.75
    if (state === 'recovering') return 0.375
  }
  if (typeof value === 'string') {
    if (norm(value) === 'fatigued') return 0.75
    if (norm(value) === 'recovering') return 0.375
  }
  return 0
}

function workoutDate(workout) {
  return dateOf(workout?.startedAt ?? workout?.date ?? workout?.createdAt ?? workout?.d ?? workout?.start)
}

function recentExerciseCounts(history, now, days = 28) {
  const counts = new Map()
  for (const workout of history) {
    const date = workoutDate(workout)
    if (!date || now - date > days * DAY_MS || date > now) continue
    for (const entry of list(workout?.exercises ?? workout?.entries)) {
      const id = entry?.id ?? entry?.exerciseId
      if (id != null) counts.set(String(id), (counts.get(String(id)) ?? 0) + 1)
    }
  }
  return counts
}

function muscleLastTrained(history, now) {
  const last = new Map()
  for (const workout of history) {
    const date = workoutDate(workout)
    if (!date || date > now) continue
    for (const entry of list(workout?.exercises ?? workout?.entries)) {
      const muscles = exerciseMuscles(entry)
      for (const muscle of muscles) {
        if (!last.has(muscle) || date > last.get(muscle)) last.set(muscle, date)
      }
    }
  }
  return last
}

function scoreExercise(exercise, recovery, recentCounts, lastTrained, now) {
  const muscles = exerciseMuscles(exercise)
  if (!muscles.length) return null
  const fatigue = muscles.reduce((sum, muscle) => sum + recoveryValue(recovery, muscle), 0) / muscles.length
  const ageDays = Math.min(30, ...muscles.map(m => lastTrained.has(m) ? (now - lastTrained.get(m)) / DAY_MS : 30))
  const repeatPenalty = recentCounts.get(String(exercise.id)) ?? 0
  // Prefer recovered muscles, movements not recently repeated, and muscles neglected longest.
  return { fatigue, score: (1 - fatigue) * 5 + ageDays / 30 - repeatPenalty * 0.65 }
}

/**
 * Select today's session.
 * @param {object} input {date, settings, exercises, recovery, history, availableEquipment}
 * @returns {{status:string, reason:string, focus?:string[], exercises?:object[], estimatedMinutes?:number}}
 */
export function generateAdaptiveWorkout(input = {}) {
  const settings = { ...DEFAULTS, ...(input.settings ?? {}) }
  const nowDate = dateOf(input.date ?? new Date())
  if (!nowDate) return { status: 'unavailable', reason: 'A valid workout date is required.' }
  const day = nowDate.getDay()
  const sessionDays = list(settings.sessionDays).map(Number)
  if (!sessionDays.includes(day)) {
    return { status: 'rest', reason: 'Today is outside your configured training days.' }
  }

  const exercises = list(input.exercises).filter(ex => ex?.id != null && isDumbbellOnly(ex))
  if (!exercises.length) {
    return { status: 'unavailable', reason: 'No exercises explicitly tagged as dumbbell-only were supplied.' }
  }

  const history = list(input.history)
  const recovery = input.recovery ?? {}
  const recentCounts = recentExerciseCounts(history, nowDate.getTime())
  const lastTrained = muscleLastTrained(history, nowDate.getTime())
  const ranked = exercises.map(exercise => {
    const score = scoreExercise(exercise, recovery, recentCounts, lastTrained, nowDate.getTime())
    return score ? { exercise, ...score } : null
  }).filter(Boolean).filter(item => item.fatigue <= settings.recoveryRecovering)
    .sort((a, b) => b.score - a.score || String(a.exercise.id).localeCompare(String(b.exercise.id)))

  if (!ranked.length) {
    return { status: 'recovery', reason: 'All available dumbbell movements involve muscles that are still recovering. Take a rest day or reassess recovery.' }
  }

  const selected = []
  const covered = new Set()
  const maxExercises = Math.max(1, finite(settings.maxExercises, DEFAULTS.maxExercises))
  for (const item of ranked) {
    const muscles = exerciseMuscles(item.exercise)
    const addsCoverage = muscles.some(muscle => !covered.has(muscle))
    if (!addsCoverage && selected.length >= settings.minExercises) continue
    if (selected.length >= maxExercises) break
    selected.push(item)
    muscles.forEach(muscle => covered.add(muscle))
  }

  const targetSets = Math.max(1, Math.min(5, finite(settings.setsPerExercise, 3)))
  const reps = Array.isArray(settings.reps) ? settings.reps : DEFAULTS.defaultReps
  const estimatedMinutes = Math.round(selected.reduce((sum, item) =>
    sum + targetSets * (finite(item.exercise.estimatedSetSeconds, 45) + finite(settings.restSeconds, 60)) / 60, 0))
  const focus = [...new Set(selected.flatMap(item => exerciseMuscles(item.exercise)))]
  return {
    status: 'ready',
    reason: 'Selected from recovered muscle groups, while penalising recently repeated exercises.',
    focus,
    estimatedMinutes,
    exercises: selected.map(({ exercise, fatigue, score }) => ({
      id: exercise.id,
      name: exercise.name ?? exercise.title ?? exercise.n ?? String(exercise.id),
      muscles: exerciseMuscles(exercise),
      sets: targetSets,
      reps: [finite(reps[0], 10), finite(reps[1], 18)],
      recoveryFatigue: Math.round(fatigue * 100) / 100,
      selectionScore: Math.round(score * 100) / 100,
      reason: fatigue <= settings.recoveryReady ? 'Target muscles are ready.' : 'Target muscles are recovering lightly; load is kept conservative.',
    })),
  }
}

export const ADAPTIVE_WORKOUT_DEFAULTS = DEFAULTS


/**
 * OpenGym state adapter. Uses the app's authoritative catalogue, muscle mapping and fatigue
 * model rather than asking callers to reconstruct any of those data structures.
 */
export function generateAdaptiveWorkoutForState(state, now = Date.now(), settings = {}) {
  const workouts = Array.isArray(state?.workouts) ? state.workouts : []
  const options = {
    unit: state?.unit,
    bodyweight: state?.bodyweight,
    bodyweightUnit: state?.bodyweightUnit,
  }
  const recovery = fatigueOf(workouts, Number(now), options)
  const exercises = allExercises(state).filter(exercise => exercise?.eq === 'dumbbell')
  return generateAdaptiveWorkout({
    date: new Date(Number(now)),
    settings,
    exercises,
    recovery,
    history: workouts,
  })
}
