/**
 * Main Application Controller
 * Connects PianoAudioEngine, PianoVisualizer, PianoKeyboardUI, Presets, Sliders, MIDI, and WAV Recording.
 */

import { DEFAULT_PARAMS, PRESETS, midiToNoteName } from './physics-constants.js';
import { PianoAudioEngine } from './audio-engine.js';
import { PianoVisualizer } from './visualizer.js';
import { PianoKeyboardUI } from './keyboard-ui.js';
import { DEMO_SONGS, DemoPlayer } from './demo-songs.js';

const SLIDER_SPECS = [
  { key: 'hammerHardness', label: 'Hammer Felt Hardness', min: 0.35, max: 1.8, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'stiffnessScale', label: 'String Stiffness (B)', min: 0.1, max: 2.2, step: 0.02, fmt: (v) => `${v.toFixed(2)}×` },
  { key: 'unisonDetune', label: 'Unison String Detune', min: 0.0, max: 2.5, step: 0.02, fmt: (v) => `${v.toFixed(2)}×` },
  { key: 'sympatheticResonance', label: 'Sympathetic Resonance', min: 0.0, max: 1.8, step: 0.02, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'soundboardResonance', label: 'Spruce Soundboard', min: 0.3, max: 1.5, step: 0.02, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'lidPosition', label: 'Grand Lid Opening', min: 0.0, max: 1.0, step: 0.01, fmt: (v) => (v < 0.15 ? 'Closed' : v < 0.6 ? 'Half Stick' : 'Full Open') },
  { key: 'stretchTuning', label: 'Railsback Stretch', min: 0.0, max: 1.4, step: 0.02, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'reverbMix', label: 'Concert Hall FDN', min: 0.0, max: 0.75, step: 0.01, fmt: (v) => `${Math.round((v / 0.75) * 100)}%` },
  { key: 'mechanicalNoise', label: 'Action & Felt Noise', min: 0.0, max: 1.5, step: 0.02, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'masterVolume', label: 'Master Gain', min: 0.1, max: 1.2, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
];

class PianoApp {
  constructor() {
    this.audio = new PianoAudioEngine();
    this.visualizer = null;
    this.keyboardUI = null;
    this.demoPlayer = null;
    this.sliderInputs = new Map();
    this.sliderValueEls = new Map();
    this.recTimerInterval = null;
    this.recStartTime = 0;

    this.initDOM();
  }

  initDOM() {
    const canvas = document.getElementById('physics-canvas');
    const keyboardContainer = document.getElementById('piano-keyboard');
    const pedalsContainer = document.getElementById('piano-pedals');

    const ensureAudio = async () => {
      if (!this.audio.initialized) {
        await this.audio.init();
        this.updateAudioBadge(true);
      } else if (this.audio.ctx && this.audio.ctx.state === 'suspended') {
        await this.audio.ctx.resume();
        this.updateAudioBadge(true);
      }
    };

    this.visualizer = new PianoVisualizer(canvas, this.audio);
    this.keyboardUI = new PianoKeyboardUI(keyboardContainer, pedalsContainer, this.audio, ensureAudio);
    this.demoPlayer = new DemoPlayer(this.audio, this.keyboardUI);

    this.audio.onTelemetry = (msg) => {
      this.visualizer.ingestTelemetry(msg);
      this.keyboardUI.syncTelemetryVisuals(msg);
      this.updateLiveMetrics(msg);
    };

    this.audio.onMidiStatus = (status) => this.updateMidiBadge(status);
    this.audio.onMidiNote = (midi, isDown, vel) => {
      this.keyboardUI.setKeyVisual(midi, isDown, vel);
    };
    this.audio.onMidiPedal = (pedal, val) => {
      this.keyboardUI.setPedalVisual(pedal, val);
    };

    this.buildPresetSelector();
    this.buildDemoSelector();
    this.buildPhysicsSliders();
    this.bindToolbarEvents(ensureAudio);

    this.visualizer.start();
  }

  buildPresetSelector() {
    const select = document.getElementById('preset-select');
    const descEl = document.getElementById('preset-subtitle');
    select.innerHTML = '';

    for (const preset of Object.values(PRESETS)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.name;
      select.appendChild(opt);
    }

    const applyPreset = (id) => {
      const preset = PRESETS[id];
      if (!preset) return;
      descEl.textContent = preset.subtitle;
      this.audio.updateParams(preset.params);
      this.syncSlidersFromParams();
    };

    select.addEventListener('change', () => applyPreset(select.value));
    applyPreset('concertGrand');
  }

  buildDemoSelector() {
    const select = document.getElementById('demo-select');
    select.innerHTML = '';
    for (const song of Object.values(DEMO_SONGS)) {
      const opt = document.createElement('option');
      opt.value = song.id;
      opt.textContent = song.title;
      select.appendChild(opt);
    }
  }

  buildPhysicsSliders() {
    const container = document.getElementById('physics-sliders');
    container.innerHTML = '';

    for (const spec of SLIDER_SPECS) {
      const row = document.createElement('div');
      row.className = 'slider-row';

      const header = document.createElement('div');
      header.className = 'slider-header';

      const label = document.createElement('label');
      label.setAttribute('for', `slider-${spec.key}`);
      label.textContent = spec.label;

      const valSpan = document.createElement('span');
      valSpan.className = 'slider-val';
      valSpan.textContent = spec.fmt(this.audio.params[spec.key]);

      header.appendChild(label);
      header.appendChild(valSpan);

      const input = document.createElement('input');
      input.type = 'range';
      input.id = `slider-${spec.key}`;
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(this.audio.params[spec.key]);

      input.addEventListener('input', () => {
        const val = Number(input.value);
        valSpan.textContent = spec.fmt(val);
        this.audio.updateParams({ [spec.key]: val });
      });

      row.appendChild(header);
      row.appendChild(input);
      container.appendChild(row);

      this.sliderInputs.set(spec.key, input);
      this.sliderValueEls.set(spec.key, valSpan);
    }
  }

  syncSlidersFromParams() {
    for (const spec of SLIDER_SPECS) {
      const val = this.audio.params[spec.key];
      const input = this.sliderInputs.get(spec.key);
      const valEl = this.sliderValueEls.get(spec.key);
      if (input && valEl && val !== undefined) {
        input.value = String(val);
        valEl.textContent = spec.fmt(val);
      }
    }
  }

  bindToolbarEvents(ensureAudio) {
    // Audio power / wake button & overlay dismiss
    const audioBtn = document.getElementById('btn-audio-power');
    const startOverlay = document.getElementById('audio-start-overlay');
    const startOverlayBtn = document.getElementById('btn-start-engine');

    const activateAudio = async () => {
      await ensureAudio();
      if (startOverlay) startOverlay.classList.add('hidden');
    };

    audioBtn.addEventListener('click', activateAudio);
    if (startOverlayBtn) {
      startOverlayBtn.addEventListener('click', activateAudio);
    }
    if (startOverlay) {
      startOverlay.addEventListener('click', (e) => {
        if (e.target === startOverlay) activateAudio();
      });
    }

    // Panic button
    document.getElementById('btn-panic').addEventListener('click', () => {
      this.demoPlayer.stop(true);
      this.audio.panic();
    });

    // Reset physics button
    document.getElementById('btn-reset-params').addEventListener('click', () => {
      document.getElementById('preset-select').value = 'concertGrand';
      this.audio.updateParams({ ...DEFAULT_PARAMS });
      this.syncSlidersFromParams();
      document.getElementById('preset-subtitle').textContent = PRESETS.concertGrand.subtitle;
    });

    // Visualizer tabs
    document.querySelectorAll('.viz-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.viz-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.visualizer.setMode(btn.dataset.mode);
      });
    });

    // Demo play / stop
    const demoPlayBtn = document.getElementById('btn-demo-play');
    const demoSelect = document.getElementById('demo-select');

    this.demoPlayer.onStateChange = (isPlaying) => {
      demoPlayBtn.textContent = isPlaying ? '■ Stop Demo' : '▶ Play Demo';
      demoPlayBtn.classList.toggle('playing', isPlaying);
    };

    demoPlayBtn.addEventListener('click', async () => {
      await activateAudio();
      if (this.demoPlayer.playing) {
        this.demoPlayer.stop(true);
      } else {
        this.demoPlayer.play(demoSelect.value);
      }
    });

    // WAV Recording
    const recBtn = document.getElementById('btn-record');
    recBtn.addEventListener('click', async () => {
      await activateAudio();
      if (!this.audio.isRecording) {
        if (this.audio.startRecording()) {
          this.recStartTime = Date.now();
          recBtn.classList.add('recording');
          recBtn.textContent = '● REC 0:00';
          this.recTimerInterval = setInterval(() => {
            const sec = Math.floor((Date.now() - this.recStartTime) / 1000);
            const m = Math.floor(sec / 60);
            const s = String(sec % 60).padStart(2, '0');
            recBtn.textContent = `● REC ${m}:${s}`;
          }, 250);
        }
      } else {
        clearInterval(this.recTimerInterval);
        this.recTimerInterval = null;
        recBtn.classList.remove('recording');
        recBtn.textContent = '● Record WAV';
        this.audio.workletNode.port.postMessage({ type: 'recording', enabled: false });
        // Give worklet 60ms to flush trailing buffer before encoding WAV
        setTimeout(() => {
          this.audio.isRecording = false;
          const blob = this.audio.encodeWavFromChunks();
          if (blob) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `grand-piano-physics-${Date.now()}.wav`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
          }
        }, 70);
      }
    });

    // MIDI Connect
    document.getElementById('btn-midi').addEventListener('click', async () => {
      await activateAudio();
      await this.audio.connectMIDI();
    });

    // Keyboard view mode & octave shift
    const viewToggleBtn = document.getElementById('btn-kbd-view');
    viewToggleBtn.addEventListener('click', () => {
      const next = this.keyboardUI.viewMode === 'fit' ? 'zoom' : 'fit';
      this.keyboardUI.setViewMode(next);
      viewToggleBtn.textContent = next === 'fit' ? '🔍 Zoom Keys' : '🎹 Fit 88 Keys';
    });

    const octLabel = document.getElementById('octave-indicator');
    document.getElementById('btn-oct-down').addEventListener('click', () => {
      octLabel.textContent = `QWERTY: ${this.keyboardUI.setOctaveShift(-1)}`;
    });
    document.getElementById('btn-oct-up').addEventListener('click', () => {
      octLabel.textContent = `QWERTY: ${this.keyboardUI.setOctaveShift(1)}`;
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Minus') {
        octLabel.textContent = `QWERTY: ${this.keyboardUI.setOctaveShift(-1)}`;
      } else if (e.code === 'Equal') {
        octLabel.textContent = `QWERTY: ${this.keyboardUI.setOctaveShift(1)}`;
      }
    });
  }

  updateAudioBadge(active) {
    const btn = document.getElementById('btn-audio-power');
    const overlay = document.getElementById('audio-start-overlay');
    if (active) {
      const srK = (this.audio.getSampleRate() / 1000).toFixed(1);
      btn.textContent = `DSP ACTIVE · ${srK} kHz`;
      btn.classList.add('active');
      if (overlay) overlay.classList.add('hidden');
    } else {
      btn.textContent = 'Start Audio Engine';
      btn.classList.remove('active');
    }
  }

  updateMidiBadge(status) {
    const btn = document.getElementById('btn-midi');
    if (!status.supported) {
      btn.textContent = 'MIDI Unavailable';
      btn.disabled = true;
    } else if (status.devices.length > 0) {
      btn.textContent = `MIDI: ${status.devices[0].slice(0, 16)}`;
      btn.classList.add('active');
    } else {
      btn.textContent = 'MIDI Ready (0 dev)';
      btn.classList.remove('active');
    }
  }

  updateLiveMetrics(msg) {
    const polyEl = document.getElementById('metric-polyphony');
    const noteEl = document.getElementById('metric-note');
    const bridgeEl = document.getElementById('metric-bridge');

    polyEl.textContent = `${msg.activeVoices.length} / 32`;
    noteEl.textContent = midiToNoteName(this.visualizer.focusMidi);
    const db = msg.bridgeEnergy > 1e-6 ? (20 * Math.log10(msg.bridgeEnergy)).toFixed(1) : '-∞';
    bridgeEl.textContent = `${db} dB`;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new PianoApp();
});
