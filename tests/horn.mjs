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

// The player's lane intersects the rear quarter of a broadside bus.
const crossing = {...lane(0), ...measurePath([{x:-100,z:50},{x:100,z:50}])}
const bus = car({lane:1, at:105, length:12})
assert.equal(honkAtTraffic({lanes:[lane(0),crossing]},[far,bus],player), bus)
assert.equal(honkAtTraffic({lanes:[lane(0),crossing]},[car({...bus,at:115})],player),null)

// Two drivers approach a fork. A stationary vehicle occupies the preferred
// exit, leaving the side street open. Compare normal and honked recovery.
function clearFork(honk) {
  const road = (start,end) => ({...lane(0),...measurePath([start,end])})
  const approach = road({x:0,z:0},{x:0,z:80})
  Object.assign(approach,{next:[1,2],stopLine:75})
  const fork = {lanes:[approach,road({x:0,z:80},{x:0,z:200}),road({x:0,z:80},{x:100,z:80})]}
  const lead = car({at:72.7,onwardFrom:0,onward:[1,2]})
  const tail = car({at:62,onwardFrom:0,onward:[1,2]})
  const obstacle = car({lane:1,at:4,dwell:120})
  const fleet = [tail,lead,obstacle]
  const driver = {x:0,z:54,heading:0}
  stepTraffic(fork,fleet,1/30,0,driver)
  assert.equal(tail.waitingOn,lead)
  assert.equal(lead.why,'queue ahead')
  if (honk) {
    assert.equal(honkAtTraffic(fork,fleet,driver),tail)
    assert.equal(lead.hornFor,3)
  }
  let firstMove
  for(let frame=1;frame<=600;frame++) {
    stepTraffic(fork,fleet,1/30,frame/30,driver)
    if (lead.at>72.8 && firstMove===undefined) firstMove=frame/30
    for (const [i,v] of fleet.entries()) for (const other of fleet.slice(i+1)) {
      assert.ok(!boxesOverlap(vehicleBox(trafficPosition(fork,v),v),vehicleBox(trafficPosition(fork,other),other)))
    }
  }
  assert.equal(lead.lane,2)
  assert.equal(tail.lane,2)
  assert.equal(obstacle.at,4)
  return firstMove
}
const withHorn = clearFork(true)
const withoutHorn = clearFork(false)
assert.ok(withHorn < 1, 'horn should prompt the lead car within a second')
assert.ok(withoutHorn >= 6 && withoutHorn < 8, 'the queue should clear on its own')
console.log(`Lead car started moving after ${withoutHorn.toFixed(1)}s, or ${withHorn.toFixed(1)}s with a horn`)
console.log('Broadside horn targeting and automatic queue recovery passed')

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

// A long vehicle could previously enter a junction with only its front half
// fitting beyond the crossing. Keep it behind the line until the queue moves.
{
  const approach = {...lane(0), ...measurePath([{x:0,z:0},{x:0,z:80}]), next:[1], stopLine:73}
  const exit = {...lane(0), ...measurePath([{x:0,z:80},{x:0,z:200}])}
  const net = {lanes:[approach,exit]}
  const truck = car({kind:'fire', at:66.8, length:11})
  const queue = car({lane:1, at:15, dwell:120})
  for (let frame = 0; frame < 150; frame++) {
    stepTraffic(net,[truck,queue],1/30,frame/30)
    assert.ok(truck.at + truck.length / 2 < approach.stopLine)
  }
  assert.equal(truck.waitingOn, queue)
  queue.dwell = 0
  for (let frame = 150; frame < 450; frame++) stepTraffic(net,[truck,queue],1/30,frame/30)
  assert.equal(truck.lane,1)
  assert.ok(truck.at - truck.length / 2 > 7)
  console.log('Long vehicle waits outside the crossing and clears it when space opens')
}

// A jam already spans the player's path. A blocked cross-street driver with
// an empty lane behind can yield, including when the player does not honk.
function blockedCrossing(honk, rearBlocked) {
  const road = {...lane(0), ...measurePath([{x:-50,z:48},{x:80,z:48}])}
  const net = {lanes:[road]}
  const crossing = car({at:50}), ahead = car({at:57, dwell:60})
  const fleet = [crossing,ahead]
  if (rearBlocked) fleet.push(car({at:44.9, dwell:60}))
  let firstMove
  for (let i = 0; i < 330; i++) {
    if (honk && i === 30) honkAtTraffic(net,fleet,player)
    stepTraffic(net,fleet,1/30,i/30,player)
    if (crossing.at < 50 && firstMove === undefined) firstMove = i/30
    for (const other of fleet.slice(1)) {
      assert.ok(!boxesOverlap(vehicleBox(trafficPosition(net,crossing),crossing),
                              vehicleBox(trafficPosition(net,other),other)))
    }
    if (crossing.yieldUntil > i/30) {
      assert.ok(trafficPosition(net,crossing).x + crossing.length / 2 < -0.9)
      return firstMove
    }
  }
  assert.equal(firstMove, undefined, 'a started reverse must finish clearing the lane')
  return firstMove
}
assert.ok(blockedCrossing(true,false) < 2)
assert.ok(blockedCrossing(false,false) >= 6)
assert.equal(blockedCrossing(true,true), undefined)
console.log('Blocked crossing driver reverses when clear and waits when boxed in')
