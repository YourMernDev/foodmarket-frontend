// Task markers on the map — FOUNDATION ONLY. There is no task backend behind this yet.
//
// A map task is a small record that can sit at a coordinate or on a map object:
//   { id: "TASK-104", title: "Clean spill", priority: "high" | "medium" | "low", status: "open",
//     objectId?: "flr_aisle2",            // attach it to a map object (the pin sits on top of it), OR
//     position?: { x, y, z } }            // put it at a spot on the floor / lot
// Later the real task system only has to hand StoreMap3D a list like this (the `tasks` prop); nothing else changes.
//
// The tasks below are EXAMPLE DATA so the marker UI can be seen. They are flagged `example: true`, shown as "example" on the
// map and in the panel, and are never sent anywhere.

export const TASK_PRIORITY_COLORS = { high: '#dc2626', medium: '#f59e0b', low: '#16a34a' }
export const TASK_PRIORITY_LABELS = { high: 'High', medium: 'Medium', low: 'Low' }

export const EXAMPLE_TASKS = [
  { id: 'TASK-104', title: 'Clean spill', priority: 'high', status: 'open', objectId: 'flr_aisle2', example: true },
  { id: 'TASK-105', title: 'Restock dairy', priority: 'medium', status: 'open', objectId: 'seg_dairy', example: true },
  { id: 'TASK-106', title: 'Check lot light', priority: 'low', status: 'open', position: { x: 60, y: 0, z: 45 }, example: true },
]

export const taskSelectId = task => `task:${task.id}`
export const isTaskSelectId = id => typeof id === 'string' && id.startsWith('task:')

// Where a task's pin points: on top of its object, or at its own coordinate. null when it can't be placed.
export function taskPosition(task, objectsById) {
  if (task.objectId) {
    const o = objectsById.get(task.objectId)
    if (!o) return null
    return { x: o.position.x, y: o.position.y + o.dimensions.height, z: o.position.z }
  }
  return task.position ? { x: task.position.x, y: task.position.y || 0, z: task.position.z } : null
}
