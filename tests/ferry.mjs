import assert from 'node:assert/strict'
import { IslandFerry } from '../src/ui/IslandFerry.js'
import { getSeaGraph, getPorts, islandAt, pointAlong } from '../src/world/islandLayout.js'

const graph = getSeaGraph()
const ports = getPorts()
const element = () => ({ focus() {}, querySelector: () => ({}) })
globalThis.document = { getElementById: element }
globalThis.window = { addEventListener() {}, removeEventListener() {} }
const vector = () => ({ set(x, y, z) { Object.assign(this, {x, y, z}) } })
const mesh = () => ({position: vector(), rotation: vector(), visible: true})
const vehicle = {
  mesh: mesh(), kind: 'pickup', body: {setEnabled(value) { this.enabled = value }},
  placeAt(x, y, z, heading) { this.mesh.position.set(x, y, z); this.heading = heading }
}
let boats = 0
const game = {
  vehicle, inputs: {onBlur() {}}, camera: {snapBehind() {}}, add() { boats++ },
  world: {seaGraph: graph, buildBoat: mesh}
}
const ferry = new IslandFerry({game, restingHeight: () => 2})
let crossings = 0
for (const origin of ports) {
  for (let index = 0; index < ports.length - 1; index++) {
    vehicle.mesh.position.set(origin.root.x, 2, origin.root.z)
    ferry.open()
    assert.equal(ferry.routes.length, ports.length - 1)
    assert.equal(new Set(ferry.routes.map(r => r.destination)).size, ports.length - 1)
    ferry.step(index)
    const {destination, route} = ferry.routes[index]
    assert.equal(ferry.routes[index].origin.id, origin.id)
    assert.notEqual(destination.id, origin.id)
    ferry.depart()
    assert.equal(vehicle.body.enabled, false)
    assert.equal(vehicle.mesh.visible, false)
    const duration = route.length / ferry.trip.speed
    ferry.update(duration / 2)
    const middle = pointAlong(route, route.length / 2, false, true)
    assert.ok(Math.hypot(ferry.mesh.position.x - middle.x, ferry.mesh.position.z - middle.z) < 1e-6)
    assert.equal(vehicle.mesh.position.x, ferry.mesh.position.x)
    ferry.update(duration)
    assert.equal(ferry.trip, null)
    assert.equal(vehicle.body.enabled, true)
    assert.equal(vehicle.mesh.visible, true)
    assert.equal(vehicle.kind, 'pickup')
    assert.equal(islandAt(vehicle.mesh.position.x, vehicle.mesh.position.z), destination.island)
    assert.equal(vehicle.heading, Math.atan2(-destination.dirX, -destination.dirZ))
    crossings++
  }
}
assert.equal(boats, 1)
console.log(crossings + ' ferry crossings passed')
