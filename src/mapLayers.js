// Map layers — categories of map objects that can be shown or hidden. Hiding a layer only hides objects visually;
// nothing is removed from the map.
import { OBJECT_TYPES } from './mapObjectTypes.js'

export const MAP_LAYERS = [
  { id: 'building',  label: 'Building' },
  { id: 'parking',   label: 'Parking' },
  { id: 'shelves',   label: 'Shelves' },
  { id: 'equipment', label: 'Equipment' },
  { id: 'tasks',     label: 'Tasks' },
  { id: 'emergency', label: 'Emergency' },
  { id: 'utilities', label: 'Utilities' },
]
export const LAYER_IDS = MAP_LAYERS.map(l => l.id)
export const layerLabel = id => (MAP_LAYERS.find(l => l.id === id) || { label: id }).label

// A "custom" object picks its own layer (metadata.category); every other type has a fixed one.
export const CUSTOM_CATEGORIES = LAYER_IDS.filter(id => id !== 'tasks')

export function layerOfType(type, metadata) {
  const def = OBJECT_TYPES[type] || OBJECT_TYPES.custom
  if (type === 'custom' && metadata && CUSTOM_CATEGORIES.includes(metadata.category)) return metadata.category
  return def.layer
}
export const layerOfObject = o => (o ? layerOfType(o.type, o.metadata) : 'equipment')

// Remembered for the browser session only (sessionStorage), one set of layers per map mode.
const KEY = 'ifm_store_map_layers_v1'
export function loadLayerMemory() { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}') || {} } catch { return {} } }
export function saveLayerMemory(mem) { try { sessionStorage.setItem(KEY, JSON.stringify(mem)) } catch { /* private mode etc. */ } }
