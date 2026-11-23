// Walk Mode spawn points. A spawn point is { id, name, position: { x, z }, yaw } — feet and radians, ground level (y is
// added by the player controller from its own eye height). Positions are DERIVED from the map, not hard-coded pixel
// coordinates, so they stay correct if the building or wall layout changes (a longer wall, a moved entrance…).
//
//   FRONT_ENTRANCE — just inside the entrance door, facing the back of the store (the walk-in default).
//   INSIDE_STORE   — the middle of the sales floor.
//   PARKING        — the front parking row, facing back toward the store.
//
// The player controller nudges the exact spot a few feet if it lands on a collider (see playerController.js `enter()`);
// these are sensible starting points, not guaranteed-clear ones.
import { layoutWall } from './storeMap.js'

export const DEFAULT_SPAWN_ID = 'SPAWN_FRONT'

export function getSpawnPoints(map) {
  const L = map.building.length, D = map.building.depth
  const doors = layoutWall(map).items.filter(i => i.kind === 'door')
  const entrance = doors.find(d => d.door === 'entrance') || doors[0]
  const frontX = entrance ? entrance.cx : L / 2
  return [
    { id: 'SPAWN_FRONT', name: 'Front Entrance', position: { x: frontX, z: -6 }, yaw: 0 },
    { id: 'SPAWN_INSIDE', name: 'Inside Store', position: { x: L / 2, z: -D * 0.5 }, yaw: 0 },
    { id: 'SPAWN_PARKING', name: 'Parking Lot', position: { x: frontX, z: 25 }, yaw: Math.PI },
  ]
}
export const spawnPoint = (map, id) => getSpawnPoints(map).find(s => s.id === id) || getSpawnPoints(map)[0]
