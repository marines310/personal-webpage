import { islandAt, seaVoyage } from './islandLayout.js'
import { BOAT_AIR_DRAFT } from './bridgeDeck.js'

// Prefer the player's own island even if another island's quay is closer.
export function ferryRoutes(graph, position) {
  const terminals = graph.nodes.flatMap((node, index) =>
    node.kind === 'berth' && node.berth === 0 ? [{ port: node.port, index }] : [])
  const island = islandAt(position.x, position.z)
  const distance = ({ port }) => Math.hypot(position.x - port.root.x, position.z - port.root.z)
  const origin = terminals.find(t => t.port.island === island) ||
    terminals.sort((a, b) => distance(a) - distance(b))[0]
  if (!origin) return []
  return terminals.filter(t => t !== origin).flatMap(destination => {
    const route = seaVoyage(graph, origin.index, destination.index, BOAT_AIR_DRAFT)
    return route ? [{ origin: origin.port, destination: destination.port, route }] : []
  })
}
