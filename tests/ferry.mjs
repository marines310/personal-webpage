// Drive the real vehicle and Rapier chassis over the pier/deck seam at both
// ends. Only DOM, input devices and decorative port scenery are stubbed.
import assert from 'node:assert/strict'
import { Game } from '../src/core/Game.js'
import { Physics } from '../src/systems/Physics.js'
import { Vehicle, REST_ABOVE_SURFACE } from '../src/world/Vehicle.js'
import { World } from '../src/world/World.js'
import { VehicleSelector } from '../src/ui/VehicleSelector.js'
import { IslandFerry } from '../src/ui/IslandFerry.js'
import { aboard, deckOffset, DECK_LENGTH } from '../src/world/ferry.js'
import { getSeaGraph, seaLegIsClear } from '../src/world/islandLayout.js'

const element = () => ({focus() {}, querySelector: () => ({})})
globalThis.document = {getElementById: element}
globalThis.window = Object.assign(new EventTarget(), {performance})
const physics = new Physics()
await physics.init()
const inputs = {getInput: () => ({forward: 1, brake: false, boost: false, steering: 0}), onBlur() {}}
const game = {physics, inputs, add() {}, remove() {}}
Game.instance = game
game.world = {
  game, seaGraph: getSeaGraph(), buildCarFerry: World.prototype.buildCarFerry,
  addStreetlight() {}, buildCargoTerminal() {}, buildFishingJetty() {}
}
const selector = {game, open: false, rolling: 0, isBusy: () => !!(ferry.trip || ferry.picking)}
const vehicle = game.vehicle = new Vehicle()
const ferry = selector.ferry = new IslandFerry(selector)
game.vehicleSelector = selector
for (const dock of ferry.docks) World.prototype.buildPort.call(game.world, dock.port)

const dt = 1/60
physics.update(dt)
function driveFrame() {
  ferry.update(dt)
  vehicle.prePhysicsUpdate(dt)
  physics.update(dt)
  vehicle.postPhysicsUpdate(dt)
}

function key(key, code) {
  window.dispatchEvent(Object.assign(new Event('keydown', {cancelable: true}), {key, code}))
}

function pad(request) {
  inputs.consumePadMenu = () => request
  VehicleSelector.prototype.readController.call(selector)
}

let crossings = 0
for (const origin of ferry.docks) {
  for (let index = 0; index < ferry.docks.length - 1; index++) {
    // Alternate a saloon and the longest drivable road vehicle.
    const kind = index % 2 ? 'bus' : 'sedan'
    vehicle.setKind(kind)
    const {port} = origin
    vehicle.placeAt(port.mid.x, REST_ABOVE_SURFACE, port.mid.z, origin.heading)
    ferry.update(dt)
    ferry.open()
    assert.ok(!ferry.picking, 'the pier is not the boat')
    assert.ok(!aboard(origin, {...port.head, y: REST_ABOVE_SURFACE}, origin.heading, vehicle.size),
              'front wheels on deck are insufficient')
    assert.ok(!aboard(origin, {x: origin.x, z: origin.z, y: -1}, origin.heading, vehicle.size),
              'a submerged vehicle cannot board')
    for (let frame = 0; frame < 420 && !ferry.picking; frame++) driveFrame()
    assert.ok(ferry.picking, 'driving forward boards the ferry at ' + port.id)
    assert.equal(ferry.origin, origin)
    assert.ok(aboard(origin, vehicle.body.translation(), vehicle.heading, vehicle.size))
    assert.equal(ferry.routes.length, 5)
    ferry.close()
    // A brief bounce must not re-arm the dialog and swallow the throttle
    // while still over the deck, even if the chassis goes above boarding height.
    const parked = vehicle.body.translation()
    vehicle.placeAt(parked.x, 1.1, parked.z, vehicle.heading)
    ferry.update(dt)
    vehicle.placeAt(parked.x, parked.y, parked.z, vehicle.heading)
    driveFrame()
    assert.ok(!ferry.picking, 'cancel allows driving off')
    if (index % 2) pad({ferry: true})
    else key('p', 'KeyP')
    for (let i = 0; i < index; i++) {
      if (index % 2) pad({step: 1})
      else key('ArrowRight', 'ArrowRight')
    }
    assert.equal(ferry.index, index)
    const {destination, route, back} = ferry.routes[index]
    for (const path of [route, back]) {
      for (let i = 1; i < path.points.length; i++) assert.ok(seaLegIsClear(path.points[i-1], path.points[i]))
    }
    const boat = origin.boat
    if (index % 2) pad({confirm: true})
    else key('Enter', 'Enter')
    assert.ok(ferry.trip && !vehicle.body.isEnabled())
    assert.ok(!origin.deck.isEnabled() && !destination.deck.isEnabled())
    for (let i = 0; i < 100; i++) {
      ferry.update(ferry.trip.duration / 100)
      physics.update(dt)
      assert.ok(vehicle.mesh.visible)
      assert.ok(vehicle.mesh.position.distanceTo(boat.position) < DECK_LENGTH / 2)
      assert.ok(boat.position.distanceTo(destination.boat.position) > 10 || !ferry.trip,
                'opposing ferries pass clear')
    }
    if (ferry.trip) ferry.update(0.01)
    assert.equal(destination.boat, boat)
    assert.ok(vehicle.body.isEnabled() && origin.deck.isEnabled() && destination.deck.isEnabled())
    assert.equal(vehicle.kind, kind)
    assert.ok(aboard(destination, vehicle.body.translation(), vehicle.heading, vehicle.size))
    assert.ok(Math.cos(vehicle.heading - destination.heading) < -0.99)
    let offset
    for (let frame = 0; frame < 420; frame++) {
      driveFrame()
      assert.ok(!ferry.picking, 'arrival leaves the driver in control')
      offset = deckOffset(destination, vehicle.body.translation())
      if (offset.along < -DECK_LENGTH / 2 - vehicle.size.length) break
    }
    assert.ok(offset.along < -DECK_LENGTH / 2 - vehicle.size.length, 'drives fully off at ' + destination.port.id)
    assert.ok(Math.abs(vehicle.body.translation().y - REST_ABOVE_SURFACE) < 0.15)
    crossings++
  }
}
console.log(crossings + ' drive-on, sail and drive-off crossings passed')
