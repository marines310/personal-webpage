import { padHints } from '../systems/gamepad.js'

// This preference only changes the guide. Both input devices stay active.
export class ControlsGuide {
  constructor(root, storage) {
    if (!root) return
    this.root = root
    this.storage = storage
    this.content = root.querySelector('#controls-hint')
    this.toggle = root.querySelector('#controls-toggle')
    this.keyboard = this.content.innerHTML
    this.buttons = [...root.querySelectorAll('[data-commands]')]
    let selected = 'keyboard'
    let hidden = false
    try { selected = storage?.getItem('command-guide') || selected } catch {}
    try { hidden = storage?.getItem('command-guide-hidden') === 'true' } catch {}
    for (const button of this.buttons) {
      button.addEventListener('click', () => {
        this.select(button.dataset.commands)
        button.blur()
      })
    }
    this.toggle?.addEventListener('click', () => {
      this.setHidden(!this.hidden)
      this.toggle.blur()
    })
    for (const button of [...this.buttons, this.toggle].filter(Boolean)) {
      // Space activates a focused guide button; driving keys still reach Inputs.
      button.addEventListener('keydown', event => {
        if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation()
      })
      button.addEventListener('keyup', event => {
        if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation()
      })
    }
    this.select(selected)
    this.setHidden(hidden)
  }

  setHidden(hidden) {
    this.hidden = hidden
    this.root.classList.toggle('is-collapsed', hidden)
    if (this.toggle) {
      this.toggle.textContent = hidden ? 'Show commands' : 'Hide commands'
      this.toggle.setAttribute('aria-expanded', String(!hidden))
    }
    try { this.storage?.setItem('command-guide-hidden', String(hidden)) } catch {}
  }

  select(value) {
    this.selected = value === 'stadia' ? 'stadia' : 'keyboard'
    for (const button of this.buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.commands === this.selected))
    }
    if (this.selected === 'keyboard') {
      this.content.innerHTML = this.keyboard
    } else {
      this.content.replaceChildren()
      for (const line of padHints('stadia')) {
        const p = this.root.ownerDocument.createElement('p')
        p.textContent = line
        this.content.appendChild(p)
      }
    }
    try { this.storage?.setItem('command-guide', this.selected) } catch {}
  }
}
