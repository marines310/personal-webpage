import { ferryRoutes } from '../world/ferry.js'
import { islandName, pointAlong, SEA_LEVEL } from '../world/islandLayout.js'

export class IslandFerry {
  constructor(selector) {
    this.selector = selector
    this.game = selector.game
    this.button = document.getElementById('ferry-button')
    this.panel = document.getElementById('ferry-panel')
    this.title = document.getElementById('ferry-title')
    this.label = document.getElementById('ferry-destination')
    this.status = document.getElementById('ferry-status')
    this.button.onclick = () => this.open()
    this.panel.querySelector('[data-prev]').onclick = () => this.step(-1)
    this.panel.querySelector('[data-next]').onclick = () => this.step(1)
    this.panel.querySelector('[data-sail]').onclick = () => this.depart()
    this.panel.querySelector('[data-cancel]').onclick = () => this.close()
    window.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return
      if (event.code === 'KeyP') this.picking ? this.close() : this.open()
      else if (!this.picking) return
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

  open() {
    if (this.picking || this.trip || this.selector.rolling > 0) return
    this.routes = ferryRoutes(this.game.world.seaGraph, this.game.vehicle.mesh.position)
    if (!this.routes.length) return
    this.index = 0
    this.picking = true
    this.button.hidden = true
    if (this.selector.open) this.selector.el.style.display = 'none'
    this.panel.hidden = false
    this.title.textContent = 'Sail from ' + islandName(this.routes[0].origin.island)
    this.step(0)
    this.panel.focus()
    this.game.inputs.onBlur()
  }

  step(by) {
    this.index = (this.index + by + this.routes.length) % this.routes.length
    this.label.textContent = islandName(this.routes[this.index].destination.island)
  }

  close() {
    this.picking = false
    this.panel.hidden = true
    this.button.hidden = false
    if (this.selector.open) this.selector.el.style.display = 'flex'
  }

  boat() {
    if (!this.mesh) {
      this.mesh = this.game.world.buildBoat(true)
      this.game.add(this.mesh)
    }
    return this.mesh
  }

  preview(inBay) {
    if (inBay) {
      const mesh = this.boat()
      const bay = this.selector.garage.bay
      mesh.position.set(bay.x, this.selector.bayHeight(), bay.z)
      mesh.rotation.y = bay.heading
    }
    if (this.mesh) this.mesh.visible = inBay
    this.game.vehicle.mesh.visible = !inBay
  }

  depart() {
    if (!this.picking) return
    const { vehicle } = this.game
    const { destination, route } = this.routes[this.index]
    this.close()
    this.selector.open = false
    if (this.selector.el) this.selector.el.style.display = 'none'
    window.removeEventListener('keydown', this.selector.onKey)
    if (vehicle.kind === 'monorail') vehicle.setKind('sedan')
    this.boat()
    this.trip = { destination, route, distance: 0, speed: Math.max(22, route.length / 40) }
    this.button.hidden = true
    this.status.hidden = false
    vehicle.currentSpeed = 0
    vehicle.body.setEnabled(false)
    vehicle.mesh.visible = false
    this.mesh.visible = true
    this.update(0)
    this.game.camera.snapBehind()
  }

  update(delta) {
    const trip = this.trip
    if (!trip) return
    const { vehicle } = this.game
    trip.distance = Math.min(trip.route.length, trip.distance + delta * trip.speed)
    const p = pointAlong(trip.route, trip.distance, false, true)
    this.mesh.position.set(p.x, SEA_LEVEL, p.z)
    this.mesh.rotation.y = p.heading
    vehicle.mesh.position.set(p.x, SEA_LEVEL + 2, p.z)
    vehicle.mesh.rotation.set(0, p.heading, 0)
    vehicle.heading = p.heading
    const seconds = Math.ceil((trip.route.length - trip.distance) / trip.speed)
    if (trip.seconds !== seconds) {
      trip.seconds = seconds
      this.status.textContent = 'Island Ferry · ' + islandName(trip.destination.island) + ' · ' + seconds + 's'
    }
    if (trip.distance < trip.route.length) return
    const port = trip.destination
    // Root of the pier is connected to the island's ring road.
    const { x, z } = port.root
    const height = this.selector.restingHeight(x, z)
    vehicle.body.setEnabled(true)
    vehicle.placeAt(x, height, z, Math.atan2(-port.dirX, -port.dirZ))
    vehicle.mesh.visible = true
    this.mesh.visible = false
    this.trip = null
    this.status.hidden = true
    this.button.hidden = false
    this.selector.leftBay = true
  }
}
