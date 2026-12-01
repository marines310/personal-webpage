import { aboard, deckOffset, DECK_LENGTH, DECK_WIDTH, DRIVE_WIDTH, ferryDocks, ferryRoutes } from '../world/ferry.js'
import { islandName, PIER_DECK_Y, pointAlong } from '../world/islandLayout.js'

export class IslandFerry {
  constructor(selector) {
    this.selector = selector
    this.game = selector.game
    this.button = document.getElementById('ferry-button')
    this.panel = document.getElementById('ferry-panel')
    this.title = document.getElementById('ferry-title')
    this.label = document.getElementById('ferry-destination')
    this.status = document.getElementById('ferry-status')
    this.docks = ferryDocks(this.game.world.seaGraph)
    for (const dock of this.docks) {
      dock.boat = this.game.world.buildCarFerry()
      dock.boat.position.set(dock.x, PIER_DECK_Y, dock.z)
      dock.boat.rotation.y = dock.heading
      this.game.add(dock.boat)
      const deck = this.game.physics.createStaticBoxAt(dock.x, PIER_DECK_Y - 0.25, dock.z,
        DECK_WIDTH, 0.5, DECK_LENGTH, dock.heading)
      dock.deck = deck.body
      const physics = this.game.physics
      for (const side of [-1, 1]) {
        const rail = physics.rapier.ColliderDesc.cuboid(0.11, 0.325, (DECK_LENGTH - 1) / 2)
          .setTranslation(side * (DRIVE_WIDTH / 2 + 0.11), 0.575, 0)
        physics.world.createCollider(rail, dock.deck)
      }
    }
    this.button.onclick = () => this.open()
    this.panel.querySelector('[data-prev]').onclick = () => this.step(-1)
    this.panel.querySelector('[data-next]').onclick = () => this.step(1)
    this.panel.querySelector('[data-sail]').onclick = () => this.depart()
    this.panel.querySelector('[data-cancel]').onclick = () => this.close()
    window.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return
      if (event.code === 'KeyP' && (this.picking || this.onDeck())) {
        this.picking ? this.close() : this.open()
      } else if (!this.picking) return
      else if (event.key === 'Escape') this.close()
      else if (['ArrowLeft','a','A'].includes(event.key)) this.step(-1)
      else if (['ArrowRight','d','D'].includes(event.key)) this.step(1)
      else if (event.key === 'Enter' || event.key === ' ') {
        if (event.target.closest?.('#ferry-panel button')) {
          event.stopImmediatePropagation()
          return
        }
        this.depart()
      } else return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
  }

  onDeck() {
    const v = this.game.vehicle
    if (this.trip || this.selector.open || this.selector.rolling > 0 || v.kind === 'monorail') return
    const at = v.body.translation()
    return this.docks.find(d => aboard(d, at, v.heading, v.size))
  }

  open(dock = this.onDeck()) {
    if (!dock || this.picking) return
    this.routes = ferryRoutes(this.game.world.seaGraph, this.docks, dock)
    if (!this.routes.length) return
    const v = this.game.vehicle
    const at = v.body.translation()
    v.placeAt(at.x, at.y, at.z, v.heading)
    this.origin = dock
    this.lastBoarded = dock
    this.index = 0
    this.picking = true
    this.button.hidden = true
    this.status.hidden = true
    this.panel.hidden = false
    this.title.textContent = 'Sail from ' + islandName(dock.port.island)
    this.step(0)
    this.panel.focus()
    this.game.inputs.onBlur()
  }

  step(by) {
    this.index = (this.index + by + this.routes.length) % this.routes.length
    this.label.textContent = islandName(this.routes[this.index].destination.port.island)
  }

  close() {
    this.picking = false
    this.panel.hidden = true
    this.button.hidden = !this.onDeck()
  }

  depart() {
    if (!this.picking) return
    const origin = this.origin
    if (this.onDeck() !== origin) { this.close(); return }
    const {vehicle} = this.game
    const chosen = this.routes[this.index]
    const dest = chosen.destination
    const at = vehicle.body.translation()
    this.close()
    this.trip = {
      ...chosen, origin, time: 0, duration: Math.min(40, chosen.route.length / 22),
      offset: deckOffset(origin, at), carY: at.y,
      carYaw: vehicle.heading - origin.heading,
      outboundYaw: origin.boat.rotation.y - origin.heading,
      returnYaw: dest.boat.rotation.y - dest.heading
    }
    origin.deck.setEnabled(false)
    dest.deck.setEnabled(false)
    vehicle.body.setEnabled(false)
    this.button.hidden = true
    this.status.hidden = false
    this.sail(0)
  }

  update(delta) {
    if (this.trip) { this.sail(delta); return true }
    if (this.picking) {
      if (this.onDeck() === this.origin) return true
      this.close()
    }
    const dock = this.onDeck()
    this.button.hidden = !dock
    if (dock && dock !== this.lastBoarded) this.open(dock)
    if (!dock) {
      const vehicle = this.game.vehicle
      const at = vehicle.body.translation()
      // A tyre crossing a seam or brushing a rail can briefly take the car
      // outside the boarding limits. Rearm only after it has left the vessel.
      if (this.lastBoarded) {
        const {along, side} = deckOffset(this.lastBoarded, at)
        const radius = Math.hypot(vehicle.size.length, vehicle.size.width) / 2
        if (Math.abs(along) <= DECK_LENGTH / 2 + radius &&
            Math.abs(side) <= DECK_WIDTH / 2 + radius) return false
        this.lastBoarded = null
      }
      const approaching = !this.selector.open && vehicle.kind !== 'monorail' &&
        this.docks.some(d => {
          const {side, along} = deckOffset(d, at)
          return Math.abs(side) < d.port.width / 2 && along < 0 &&
            along > -d.port.length - DECK_LENGTH && Math.cos(vehicle.heading - d.heading) > 0.5
        })
      this.status.hidden = !approaching
      if (approaching && this.status.textContent !== 'Drive onto the ferry to choose an island') {
        this.status.textContent = 'Drive onto the ferry to choose an island'
      }
    }
    return !!this.picking
  }

  sail(delta) {
    const t = this.trip
    t.time = Math.min(t.duration, t.time + delta)
    const progress = t.time / t.duration
    // Both ferries reach opposite sides of the passing place halfway through.
    const pose = (route, meet) => {
      const distance = progress < 0.5 ? progress * 2 * meet :
        meet + (progress * 2 - 1) * (route.length - meet)
      return pointAlong(route, distance, false, true)
    }
    const out = pose(t.route, t.meet), back = pose(t.back, t.backMeet)
    const {origin, destination} = t
    origin.boat.position.set(out.x, PIER_DECK_Y, out.z)
    origin.boat.rotation.y = out.heading + t.outboundYaw
    destination.boat.position.set(back.x, PIER_DECK_Y, back.z)
    destination.boat.rotation.y = back.heading + t.returnYaw

    const v = this.game.vehicle
    const sin = Math.sin(out.heading), cos = Math.cos(out.heading)
    const x = out.x + cos * t.offset.side + sin * t.offset.along
    const z = out.z - sin * t.offset.side + cos * t.offset.along
    v.heading = out.heading + t.carYaw
    v.mesh.position.set(x, t.carY, z)
    v.mesh.rotation.set(0, v.heading, 0)
    const seconds = Math.ceil(t.duration - t.time)
    const name = islandName(destination.port.island)
    if (t.seconds !== seconds) {
      t.seconds = seconds
      this.status.textContent = 'Island Ferry · ' + name + ' · ' + seconds + 's'
    }
    if (progress < 1) return

    const arrived = origin.boat
    origin.boat = destination.boat
    destination.boat = arrived
    origin.deck.setEnabled(true)
    destination.deck.setEnabled(true)
    v.body.setEnabled(true)
    v.placeAt(x, t.carY, z, v.heading)
    this.trip = null
    this.lastBoarded = destination
    this.button.hidden = false
    this.status.textContent = name + ' · Drive off onto the pier'
  }
}
