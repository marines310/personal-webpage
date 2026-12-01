import assert from 'node:assert/strict'
import { honkAtTraffic, stepTraffic, trafficPosition, measurePath, vehicleBox, boxesOverlap } from '../src/world/islandLayout.js'
const lane = x => ({...measurePath([{x,z:0},{x,z:200}]), width: 12, next: [], toNode: null, fromNode: null, stops: [], back: -1})
const net = {lanes: [lane(0), lane(2.4), lane(10)]}
const car = (over = {}) => ({kind:'sedan',lane:0,at:50,speed:0,cruise:10,length:4,wide:2,dwell:0,heading:0,rand:()=>0.5,...over})
const player = {x:0,z:40,heading:0}
const near = car(), far = car({at:65}), behind = car({at:30}), beside = car({lane:2})
assert.equal(honkAtTraffic(net,[far,behind,beside,near],player),near)
assert.equal(near.hornFor,3)
assert.ok(!far.hornFor && !behind.hornFor && !beside.hornFor)
assert.equal(honkAtTraffic(net,[far],{...player,heading:Math.PI}),null)
assert.equal(honkAtTraffic(net,[car({at:80})],player),null)
assert.equal(honkAtTraffic(net,[car({dwell:5})],player),null)
// A nearby car on a separate overlapping road creates an excessive courtesy stop.
// Honking lets the driver take available space, subject to the collision veto.
function run(honk) {
  const v = car(), blocker = car({lane:1,at:57,dwell:10})
  const fleet = [v,blocker]
  if (honk) honkAtTraffic(net,fleet,player)
  for (let i=0;i<60;i++) {
    stepTraffic(net,fleet,1/60,i/60,player)
    assert.ok(!boxesOverlap(vehicleBox(trafficPosition(net,v),v),vehicleBox(trafficPosition(net,blocker),blocker)))
  }
  return v.at
}
const normal = run(false), prompted = run(true)
assert.ok(prompted > normal + 0.2, `horn should prompt movement: ${normal} / ${prompted}`)
// A horn cannot force a car through a queue or through a red light.
const queued = car(), ahead = car({at:57,dwell:10})
honkAtTraffic(net,[queued,ahead],player)
for(let i=0;i<60;i++) stepTraffic(net,[queued,ahead],1/60,i/60,player)
assert.equal(queued.at,50)
const redNet = {lanes:[{...lane(0),signal:{offset:0},signalGroup:1,stopLine:195}]}
const stopped = car({at:192.6})
honkAtTraffic(redNet,[stopped],{x:0,z:185,heading:0})
for(let i=0;i<60;i++) stepTraffic(redNet,[stopped],1/60,i/60)
assert.equal(stopped.at,192.6)
assert.equal(stopped.why,'red light')
for(let i=60;i<200;i++) stepTraffic(redNet,[stopped],1/60,i/60)
assert.equal(stopped.hornFor,0)
console.log('Horn targeting, traffic movement, collisions, red lights and expiry passed')

// The horn uses short-lived audio nodes and honours the existing mute switch.
const { Audio } = await import('../src/systems/Audio.js')
const audio = new Audio()
const notes = []
let disconnected = 0
const parameter = {setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}}
audio.ctx = {currentTime: 10, state: 'running',
  createGain: () => ({gain: parameter, connect() {}, disconnect() {disconnected++}}),
  createOscillator: () => { const note = {frequency: {}, connect() {}, disconnect() {disconnected++}, start(t) {this.startAt=t}, stop(t) {this.stopAt=t}}; notes.push(note); return note }
}
audio.master = {}
audio.horn(); assert.equal(notes.length,0,'mute also mutes the horn')
audio.enabled = true; audio.horn()
assert.equal(notes.length,2)
assert.deepEqual(notes.map(n => n.frequency.value),[350,440])
assert.ok(notes.every(n => n.stopAt > n.startAt && n.stopAt-n.startAt < 0.5))
notes.forEach(n => n.onended())
assert.equal(disconnected,3,'both oscillators and their gain are disconnected')
console.log('Horn sound envelope, mute and node cleanup passed')
