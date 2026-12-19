/**
 * 88-Key Interactive Piano Keyboard, Velocity-Sensitive Pointer Input,
 * PC QWERTY Mapping, and 3-Pedal Brass Assembly.
 */

import { MIDI_MIN, MIDI_MAX, isBlackKey, midiToNoteName } from './physics-constants.js';

// PC Keyboard -> semitone offset from baseOctave * 12 (C3 = 48 by default)
const KEY_MAP = {
  KeyZ: 0,
  KeyS: 1,
  KeyX: 2,
  KeyD: 3,
  KeyC: 4,
  KeyV: 5,
  KeyG: 6,
  KeyB: 7,
  KeyH: 8,
  KeyN: 9,
  KeyJ: 10,
  KeyM: 11,
  Comma: 12,
  KeyL: 13,
  Period: 14,
  Semicolon: 15,
  Slash: 16,
  // Upper manual row (C+1 octave)
  KeyQ: 12,
  Digit2: 13,
  KeyW: 14,
  Digit3: 15,
  KeyE: 16,
  KeyR: 17,
  Digit5: 18,
  KeyT: 19,
  Digit6: 20,
  KeyY: 21,
  Digit7: 22,
  KeyU: 23,
  KeyI: 24,
  Digit9: 25,
  KeyO: 26,
  Digit0: 27,
  KeyP: 28,
  BracketLeft: 29,
};

export class PianoKeyboardUI {
  constructor(containerEl, pedalsContainerEl, audioEngine, onInteract) {
    this.container = containerEl;
    this.pedalsContainer = pedalsContainerEl;
    this.audio = audioEngine;
    this.onInteract = onInteract;

    this.keyElements = new Map(); // midi -> HTMLElement
    this.activePointerKeys = new Map(); // pointerId -> midi
    this.pressedKeys = new Set(); // active physical/computer keys
    this.pcKeyMidiMap = new Map(); // KeyboardEvent.code -> midi
    this.baseMidi = 48; // C3
    this.viewMode = 'fit'; // 'fit' | 'zoom'
    this.lastVelocity = 0;

    this.pedalElements = {};
    this.pedalState = { unaCorda: false, sostenuto: false, sustain: false };

    this.buildKeyboard();
    this.buildPedals();
    this.bindEvents();
  }

  buildKeyboard() {
    this.container.innerHTML = '';
    const inner = document.createElement('div');
    inner.className = 'piano-keys-track';
    this.trackEl = inner;

    // Count 52 white keys
    const whiteIndices = new Map();
    let whiteCount = 0;
    for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
      if (!isBlackKey(midi)) {
        whiteIndices.set(midi, whiteCount);
        whiteCount++;
      }
    }
    this.totalWhiteKeys = whiteCount; // 52

    // Create white keys
    for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
      if (isBlackKey(midi)) continue;
      const wIdx = whiteIndices.get(midi);
      const keyEl = document.createElement('div');
      keyEl.className = 'piano-key white-key';
      keyEl.dataset.midi = String(midi);
      keyEl.style.left = `${(wIdx / whiteCount) * 100}%`;
      keyEl.style.width = `${100 / whiteCount}%`;

      const pc = midi % 12;
      if (pc === 0 || midi === MIDI_MIN) {
        const label = document.createElement('span');
        label.className = 'key-label';
        label.textContent = midiToNoteName(midi);
        keyEl.appendChild(label);
      }

      inner.appendChild(keyEl);
      this.keyElements.set(midi, keyEl);
    }

    // Create black keys overlaid with exact piano geometry offset
    const blackWidthPct = (0.62 / whiteCount) * 100;
    for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
      if (!isBlackKey(midi)) continue;
      const prevWhiteIdx = whiteIndices.get(midi - 1);
      const pc = midi % 12;
      // Slight acoustic offset for C#/D# and F#/G#/A# visual realism
      let bias = 0;
      if (pc === 1 || pc === 6) bias = -0.06;
      else if (pc === 3 || pc === 10) bias = 0.06;

      const centerPct = ((prevWhiteIdx + 1 + bias) / whiteCount) * 100;
      const keyEl = document.createElement('div');
      keyEl.className = 'piano-key black-key';
      keyEl.dataset.midi = String(midi);
      keyEl.style.left = `${centerPct - blackWidthPct * 0.5}%`;
      keyEl.style.width = `${blackWidthPct}%`;

      inner.appendChild(keyEl);
      this.keyElements.set(midi, keyEl);
    }

    this.container.appendChild(inner);
  }

  buildPedals() {
    this.pedalsContainer.innerHTML = '';
    const defs = [
      { id: 'unaCorda', label: 'UNA CORDA', hint: 'Shift' },
      { id: 'sostenuto', label: 'SOSTENUTO', hint: 'Ctrl' },
      { id: 'sustain', label: 'DAMPER / SUSTAIN', hint: 'Space' },
    ];

    for (const def of defs) {
      const wrap = document.createElement('button');
      wrap.type = 'button';
      wrap.className = 'pedal-unit';
      wrap.dataset.pedal = def.id;
      wrap.innerHTML = `
        <span class="pedal-brass"></span>
        <span class="pedal-label">${def.label}</span>
        <span class="pedal-shortcut">[${def.hint}]</span>
      `;
      this.pedalsContainer.appendChild(wrap);
      this.pedalElements[def.id] = wrap;

      wrap.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.ensureAudio();
        this.toggleOrSetPedal(def.id, true);
      });
      wrap.addEventListener('pointerup', () => {
        this.toggleOrSetPedal(def.id, false);
      });
      wrap.addEventListener('pointerleave', () => {
        if (this.pedalState[def.id] && !wrap.dataset.latched) {
          this.toggleOrSetPedal(def.id, false);
        }
      });
      // Right-click or double-click latches sustain pedal for hands-free mouse playing
      wrap.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.ensureAudio();
        const next = !this.pedalState[def.id];
        wrap.dataset.latched = next ? '1' : '';
        this.toggleOrSetPedal(def.id, next);
      });
    }
  }

  async ensureAudio() {
    if (this.onInteract) {
      await this.onInteract();
    }
  }

  setViewMode(mode) {
    this.viewMode = mode;
    if (mode === 'zoom') {
      this.container.classList.add('zoom-mode');
      // Center around middle C
      requestAnimationFrame(() => {
        const maxScroll = this.container.scrollWidth - this.container.clientWidth;
        this.container.scrollLeft = maxScroll * 0.45;
      });
    } else {
      this.container.classList.remove('zoom-mode');
      this.container.scrollLeft = 0;
    }
  }

  setOctaveShift(delta) {
    this.baseMidi = Math.max(24, Math.min(72, this.baseMidi + delta * 12));
    return midiToNoteName(this.baseMidi);
  }

  computeVelocityFromEvent(keyEl, clientY) {
    const rect = keyEl.getBoundingClientRect();
    const relY = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    // Top of key = pp (~0.25), bottom tip of key = ff (~0.98)
    return 0.25 + relY * 0.73;
  }

  triggerNoteOn(midi, velocity) {
    this.lastVelocity = velocity;
    this.audio.noteOn(midi, velocity);
    this.setKeyVisual(midi, true, velocity);
  }

  triggerNoteOff(midi) {
    this.audio.noteOff(midi);
    this.setKeyVisual(midi, false, 0);
  }

  setKeyVisual(midi, isDown, velocity = 0.75) {
    const el = this.keyElements.get(midi);
    if (!el) return;
    if (isDown) {
      el.classList.add('pressed');
      el.style.setProperty('--press-depth', `${(0.5 + velocity * 0.5).toFixed(2)}`);
    } else {
      el.classList.remove('pressed');
    }
  }

  syncTelemetryVisuals(telemetry) {
    const activeSet = new Set();
    const heldSet = new Set();
    for (const v of telemetry.activeVoices) {
      if (v.keyDown) activeSet.add(v.midi);
      else if (v.sustainHeld) heldSet.add(v.midi);
    }

    for (const [midi, el] of this.keyElements.entries()) {
      el.classList.toggle('sustaining', !activeSet.has(midi) && heldSet.has(midi));
      if (!activeSet.has(midi) && !this.pressedKeys.has(midi)) {
        // Keep demo-song visual sync accurate without sticking
        el.classList.remove('pressed');
      } else if (activeSet.has(midi)) {
        el.classList.add('pressed');
      }
    }
  }

  toggleOrSetPedal(pedal, down) {
    this.pedalState[pedal] = down;
    const val = down ? 1.0 : 0.0;
    this.audio.setPedal(pedal, val);
    this.setPedalVisual(pedal, val);
  }

  setPedalVisual(pedal, val) {
    const el = this.pedalElements[pedal];
    if (!el) return;
    el.classList.toggle('active', val >= 0.35);
  }

  bindEvents() {
    // Pointer interactions on keys (supports multi-touch & glissando)
    this.trackEl.addEventListener('pointerdown', async (e) => {
      const keyEl = e.target.closest('.piano-key');
      if (!keyEl) return;
      e.preventDefault();
      await this.ensureAudio();
      const midi = Number(keyEl.dataset.midi);
      const vel = this.computeVelocityFromEvent(keyEl, e.clientY);

      this.activePointerKeys.set(e.pointerId, midi);
      this.pressedKeys.add(midi);
      this.triggerNoteOn(midi, vel);
      try {
        this.trackEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture issues
      }
    });

    this.trackEl.addEventListener('pointermove', (e) => {
      if (!this.activePointerKeys.has(e.pointerId)) return;
      const elUnder = document.elementFromPoint(e.clientX, e.clientY);
      const keyEl = elUnder ? elUnder.closest('.piano-key') : null;
      if (!keyEl) return;
      const newMidi = Number(keyEl.dataset.midi);
      const prevMidi = this.activePointerKeys.get(e.pointerId);
      if (newMidi !== prevMidi) {
        this.pressedKeys.delete(prevMidi);
        this.triggerNoteOff(prevMidi);
        const vel = this.computeVelocityFromEvent(keyEl, e.clientY);
        this.activePointerKeys.set(e.pointerId, newMidi);
        this.pressedKeys.add(newMidi);
        this.triggerNoteOn(newMidi, vel);
      }
    });

    const releasePointer = (e) => {
      const midi = this.activePointerKeys.get(e.pointerId);
      if (midi !== undefined) {
        this.activePointerKeys.delete(e.pointerId);
        this.pressedKeys.delete(midi);
        this.triggerNoteOff(midi);
      }
    };

    this.trackEl.addEventListener('pointerup', releasePointer);
    this.trackEl.addEventListener('pointercancel', releasePointer);

    // PC Keyboard playing
    window.addEventListener('keydown', async (e) => {
      if (e.repeat) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;

      if (e.code === 'Space') {
        e.preventDefault();
        await this.ensureAudio();
        this.toggleOrSetPedal('sustain', true);
        return;
      }
      if (e.key === 'Shift') {
        await this.ensureAudio();
        this.toggleOrSetPedal('unaCorda', true);
        return;
      }
      if (e.key === 'Control') {
        await this.ensureAudio();
        this.toggleOrSetPedal('sostenuto', true);
        return;
      }

      const offset = KEY_MAP[e.code];
      if (offset !== undefined) {
        e.preventDefault();
        await this.ensureAudio();
        const midi = this.baseMidi + offset;
        if (midi >= MIDI_MIN && midi <= MIDI_MAX) {
          this.pcKeyMidiMap.set(e.code, midi);
          this.pressedKeys.add(midi);
          this.triggerNoteOn(midi, 0.78);
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.toggleOrSetPedal('sustain', false);
        return;
      }
      if (e.key === 'Shift') {
        this.toggleOrSetPedal('unaCorda', false);
        return;
      }
      if (e.key === 'Control') {
        this.toggleOrSetPedal('sostenuto', false);
        return;
      }

      const midi = this.pcKeyMidiMap.get(e.code);
      if (midi !== undefined) {
        this.pcKeyMidiMap.delete(e.code);
        this.pressedKeys.delete(midi);
        this.triggerNoteOff(midi);
      }
    });
  }
}
