import assert from 'node:assert/strict'
import { Inputs } from '../src/systems/Inputs.js'
import { ControlsGuide } from '../src/ui/ControlsGuide.js'

class Element extends EventTarget {
  constructor(mode) { super(); this.dataset = { commands: mode }; this.attrs = {}; this.children = []; this.innerHTML = 'keyboard guide' }
  setAttribute(k, v) { this.attrs[k] = v }
  blur() { document.activeElement = document.body }
  replaceChildren() { this.children = [] }
  appendChild(p) { this.children.push(p) }
}
const content = new Element()
const toggle = new Element()
const buttons = [new Element('stadia'), new Element('keyboard')]
const root = { classList: { toggle() {} }, querySelector: selector => selector === '#controls-toggle' ? toggle : content, querySelectorAll: () => buttons,
  ownerDocument: { createElement: () => new Element() } }
const values = new Map()
const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) }
globalThis.window = new EventTarget()
globalThis.document = { body: {}, activeElement: null, getElementById: () => null }
const inputs = new Inputs()
const guide = new ControlsGuide(root, storage)
let pad = { id: 'Stadia Controller', index: 0, connected: true, mapping: 'standard',
  axes: [0, 0, 0, 0], buttons: Array.from({length: 17}, () => ({value: 0, pressed: false})) }
Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {getGamepads: () => [pad]}})
const key = (code, repeat = false) => ({code, repeat, preventDefault() {}})
for (const mode of ['stadia', 'keyboard']) {
  buttons[mode === 'stadia' ? 0 : 1].dispatchEvent(new Event('click'))
  assert.equal(guide.selected, mode)
  assert.equal(values.get('command-guide'), mode)
  assert.equal(buttons.find(b => b.dataset.commands === mode).attrs['aria-pressed'], 'true')
  for (const [code, axis, value] of [['KeyW','forward',1], ['ArrowUp','forward',1], ['KeyS','forward',-1], ['ArrowDown','forward',-1], ['KeyA','steering',1], ['ArrowLeft','steering',1], ['KeyD','steering',-1], ['ArrowRight','steering',-1], ['Space','brake',true], ['ShiftLeft','boost',true]]) {
    inputs.update(1/60)
    inputs.onKeyDown(key(code))
    assert.equal(inputs.getInput()[axis], value, mode + ': ' + code)
    inputs.onKeyUp(key(code))
    assert.ok(!inputs.getInput()[axis])
    assert.equal(guide.selected, mode, 'input never changes the selected guide')
  }
  inputs.onKeyDown(key('KeyH')); assert.equal(inputs.consumeHorn(), true)
  assert.equal(inputs.consumeHorn(), false)
  inputs.onKeyDown(key('KeyH', true)); assert.equal(inputs.consumeHorn(), false)
}
// Both controllers remain live regardless of the help selection.
pad.axes = [-1,-1,0,0]; inputs.update(1/60)
assert.deepEqual(inputs.getInput(), {forward: 1, steering: 1, boost: false, brake: false})
inputs.onKeyDown(key('Space')); assert.equal(inputs.getInput().brake, true)
inputs.onKeyUp(key('Space'))
pad.buttons[1] = {value: 1, pressed: true}; inputs.update(1/60)
assert.equal(inputs.consumeHorn(), true)
inputs.update(1/60); assert.equal(inputs.consumeHorn(), false)
pad.buttons[1] = {value: 0, pressed: false}; inputs.update(1/60)
inputs.menuOpen = true; pad.buttons[1] = {value: 1, pressed: true}; inputs.update(1/60)
assert.equal(inputs.consumeHorn(), false, 'no controller horn in the garage')
pad = null; inputs.menuOpen = false; inputs.update(1/60)
inputs.onKeyDown(key('KeyW')); assert.equal(inputs.getInput().forward, 1)
inputs.onBlur(); assert.equal(inputs.getInput().forward, 0)
guide.select('stadia')
toggle.dispatchEvent(new Event('click'))
assert.equal(guide.hidden, true)
assert.equal(toggle.textContent, 'Show commands')
assert.equal(toggle.attrs['aria-expanded'], 'false')
const restored = new ControlsGuide(root, storage)
assert.equal(restored.selected, 'stadia')
assert.equal(restored.hidden, true)
restored.setHidden(false)
assert.equal(toggle.textContent, 'Hide commands')
assert.equal(restored.selected, 'stadia')
assert.equal(values.get('command-guide-hidden'), 'false')
const blocked = new ControlsGuide(root, {getItem() {throw Error()}, setItem() {throw Error()}})
blocked.select('stadia'); assert.equal(blocked.selected, 'stadia')
inputs.destroy()
console.log('Keyboard, gamepad, horn pulses and guide persistence passed')
