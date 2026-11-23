// Map modes — same 3D store, different focus. A mode chooses which layers start visible, which camera view it opens with
// and what the side panel shows. Adding a mode = adding an entry here. (No Security mode yet.)
import { LAYER_IDS } from './mapLayers.js'

// view: one of the overview cameras ('outside' | 'inside' | 'top' | 'lot') a mode opens with. Walk Mode is a separate,
// dedicated Map View / Walk Mode toggle in FloorMap.jsx now, not tied to any one map mode — picking a different map
// mode while walking does not knock you out of first person.
export const MAP_MODES = {
  operations: { label: 'Operations', view: 'outside', layers: LAYER_IDS, help: 'The whole store and property.' },
  inventory:  { label: 'Inventory',  view: 'top',  layers: ['building', 'shelves', 'equipment'], help: 'Shelves, racks, coolers, freezers and their departments.' },
  parking:    { label: 'Parking',    view: 'lot',  layers: ['building', 'parking'], help: 'The property and every parking space.' },
  emergency:  { label: 'Emergency',  view: 'top',  layers: ['building', 'emergency', 'utilities'], emphasize: ['emergency', 'utilities'], help: 'Exits, extinguishers, first aid and electrical panels.' },
  edit:       { label: 'Edit Map',   view: 'top',  layers: LAYER_IDS, requiresEdit: true, editing: true, help: 'Move, rotate, resize, add and delete map objects.' },
}
export const MODE_IDS = Object.keys(MAP_MODES)
