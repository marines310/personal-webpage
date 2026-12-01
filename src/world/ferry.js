import {
  getBridges, legClearance, measurePath, PIER_DECK_Y, seaLegIsClear, seaVoyage
} from './islandLayout.js'
import { BOAT_AIR_DRAFT } from './bridgeDeck.js'

export const DECK_LENGTH = 20
export const DECK_WIDTH = 9
export const DRIVE_WIDTH = 6.6
// Loaded buses and the wheelhouses both need clearance above the waterline.
const AIR_DRAFT = Math.max(5.2, BOAT_AIR_DRAFT)

export function ferryDocks(graph) {
  return graph.nodes.flatMap((node, index) => {
    if (node.kind !== 'approach') return []
    const port = node.port
    return [{
      port, index, heading: port.rotationY,
      x: port.head.x + port.dirX * DECK_LENGTH / 2,
      z: port.head.z + port.dirZ * DECK_LENGTH / 2
    }]
  })
}

export function deckOffset(dock, at) {
  const dx = at.x - dock.x, dz = at.z - dock.z
  return {
    side: dx * dock.port.dirZ - dz * dock.port.dirX,
    along: dx * dock.port.dirX + dz * dock.port.dirZ
  }
}

export function aboard(dock, at, heading, size) {
  if (at.y < PIER_DECK_Y || at.y > PIER_DECK_Y + 1) return false
  const {side, along} = deckOffset(dock, at)
  const sin = Math.abs(Math.sin(heading - dock.heading))
  const cos = Math.abs(Math.cos(heading - dock.heading))
  return Math.abs(side) + (size.width * cos + size.length * sin) / 2 <= DRIVE_WIDTH / 2 &&
    Math.abs(along) + (size.length * cos + size.width * sin) / 2 <= DECK_LENGTH / 2 - 0.4
}

// Dispatch the other dock's ferry back to the vacated berth. Pick a passing
// place in open water so the two vessels can meet without sharing a lane.
function crossingPaths(points, bridges) {
  const main = measurePath(points)
  const candidates = points.slice(1).map((b, i) => {
    const start = main.cumulative[i], end = main.cumulative[i + 1]
    return {i, b, span: end - start, distance: Math.abs((start + end - main.length) / 2)}
  }).filter(c => c.span > 64).sort((a, b) => a.distance - b.distance)
  for (const {i, b, span} of candidates) {
    const a = points[i]
    const fx = (b.x - a.x) / span, fz = (b.z - a.z) / span
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2
    for (const side of [1, -1]) {
      const pass = {x: mx + side * fz * 18, z: mz - side * fx * 18}
      if (![a,b].every(p => seaLegIsClear(p, pass) && legClearance(p, pass, bridges) >= AIR_DRAFT)) continue
      const back = measurePath([...points.slice(0, i + 1), pass, ...points.slice(i + 1)].reverse())
      return {route: main, back, meet: main.cumulative[i] + span / 2,
              backMeet: back.cumulative[points.length - 1 - i]}
    }
  }
  return null
}

export function ferryRoutes(graph, docks, origin) {
  const bridges = getBridges()
  return docks.filter(d => d !== origin).flatMap(destination => {
    const voyage = seaVoyage(graph, origin.index, destination.index, AIR_DRAFT)
    if (!voyage) return []
    const paths = crossingPaths([origin, ...voyage.points, destination], bridges)
    return paths ? [{destination, ...paths}] : []
  })
}
