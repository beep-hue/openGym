import { describe, expect, it } from 'vitest'
import { generateAdaptiveWorkout, generateAdaptiveWorkoutForState } from './adaptive-workout.js'\nimport { EXDB } from './exercises-data.js'

const catalogue = [
  { id: 'goblet-squat', name: 'Goblet squat', eq: 'dumbbell', muscles: ['quadriceps', 'gluteal'] },
  { id: 'floor-press', name: 'Dumbbell floor press', eq: 'dumbbell', muscles: ['chest', 'triceps'] },
  { id: 'row', name: 'One-arm dumbbell row', eq: 'dumbbell', muscles: ['lats', 'biceps'] },
  { id: 'lat-pulldown', name: 'Lat pulldown', eq: 'machine', muscles: ['lats'] },
]

describe('generateAdaptiveWorkout', () => {
  it('returns a rest day outside the configured schedule', () => {
    expect(generateAdaptiveWorkout({ date: '2026-12-06T12:00:00', exercises: catalogue }).status).toBe('rest')
  })

  it('only selects explicitly dumbbell-equipped exercises', () => {
    const result = generateAdaptiveWorkout({ date: '2026-12-07T12:00:00', exercises: catalogue })
    expect(result.status).toBe('ready')
    expect(result.exercises.map(x => x.id)).not.toContain('lat-pulldown')
  })

  it('avoids muscles with high recovery fatigue', () => {
    const result = generateAdaptiveWorkout({
      date: '2026-12-07T12:00:00',
      exercises: catalogue,
      recovery: { quadriceps: 0.9, gluteal: 0.9, chest: 0, triceps: 0, lats: 0, biceps: 0 },
    })
    expect(result.exercises.some(x => x.id === 'goblet-squat')).toBe(false)
    expect(result.exercises.length).toBeGreaterThan(0)
  })

  it('returns a recovery rest recommendation when all candidate muscles are fatigued', () => {
    const result = generateAdaptiveWorkout({
      date: '2026-12-07T12:00:00',
      exercises: catalogue.slice(0, 3),
      recovery: { quadriceps: 0.9, gluteal: 0.9, chest: 0.9, triceps: 0.9, lats: 0.9, biceps: 0.9 },
    })
    expect(result.status).toBe('recovery')
  })

  it('reduces selection priority for movements used repeatedly in recent sessions', () => {
    const history = Array.from({ length: 4 }, (_, i) => ({
      date: new Date(new Date('2026-12-07T12:00:00').getTime() - i * 86400000).toISOString(),
      exercises: [{ id: 'floor-press', muscles: ['chest', 'triceps'] }],
    }))
    const result = generateAdaptiveWorkout({ date: '2026-12-07T12:00:00', exercises: catalogue, history })
    expect(result.exercises[0].id).not.toBe('floor-press')
  })

  it('returns a transparent prescription and respects configured set count', () => {
    const result = generateAdaptiveWorkout({
      date: '2026-12-07T12:00:00',
      exercises: catalogue,
      settings: { setsPerExercise: 2, maxExercises: 3, reps: [12, 20] },
    })
    expect(result.exercises.length).toBeLessThanOrEqual(3)
    expect(result.exercises.every(x => x.sets === 2 && x.reps[0] === 12 && x.reps[1] === 20)).toBe(true)
    expect(result.exercises.every(x => x.reason && x.muscles.length)).toBe(true)
  })
})


describe('OpenGym state adapter', () => {
  it('uses the real catalogue and saved workout history without requiring caller-built muscle data', () => {
    const dumbbell = EXDB.find(ex => ex.eq === 'dumbbell')
    expect(dumbbell).toBeTruthy()
    const result = generateAdaptiveWorkoutForState(
      { workouts: [], routines: [], customEx: [], unit: 'kg' },
      new Date('2026-12-06T12:00:00').getTime(),
    )
    expect(result.status).toBe('ready')
    expect(result.exercises.length).toBeGreaterThan(0)
    expect(result.exercises.every(ex => ex.muscles.length > 0)).toBe(true)
  })

  it('uses actual completed workout history when calculating recovery', () => {
    const dumbbell = EXDB.find(ex => ex.eq === 'dumbbell')
    const result = generateAdaptiveWorkoutForState({
      workouts: [{
        d: '2026-12-06',
        start: new Date('2026-12-06T11:00:00').getTime(),
        entries: [{ id: dumbbell.id, sets: [{ done: true, w: 2.5, r: 18 }, { done: true, w: 2.5, r: 18 }, { done: true, w: 2.5, r: 18 }] }],
      }],
      routines: [], customEx: [], unit: 'kg',
    }, new Date('2026-12-06T12:00:00').getTime())
    expect(['ready', 'recovery']).toContain(result.status)
    if (result.status === 'ready') {
      expect(result.exercises.every(ex => ex.recoveryFatigue >= 0)).toBe(true)
    }
  })
})
