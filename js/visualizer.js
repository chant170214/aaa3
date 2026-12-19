/**
 * High-DPI Acoustic Physics Visualizer
 * 3 Modes:
 * 1. "action"   - Real-time Hammer-String Action, Unison Strings & Bridge Coupling
 * 2. "harp"     - Top-down Grand Piano Iron Plate & 88 Cross-Strung Harp
 * 3. "spectrum" - Real-time FFT Spectrum + Theoretical Inharmonic Partial Overlays
 */

import {
  MIDI_MIN,
  MIDI_MAX,
  NUM_KEYS,
  computeKeyPhysics,
  midiToNoteName,
} from './physics-constants.js';

export class PianoVisualizer {
  constructor(canvas, audioEngine) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.audio = audioEngine;
    this.mode = 'action'; // 'action' | 'harp' | 'spectrum'

    // Latest telemetry snapshot from AudioWorklet
    this.telemetry = {
      activeVoices: [],
      bridgeEnergy: 0,
      hammerEvents: [],
      pedals: { sustain: 0, sostenuto: 0, unaCorda: 0 },
    };

    // Visual focus state (last struck note or highest-energy voice)
    this.focusMidi = 69; // A4 default
    this.keyEnergyMap = new Float32Array(NUM_KEYS);
    this.keyDownMap = new Uint8Array(NUM_KEYS);
    this.keyHeldMap = new Uint8Array(NUM_KEYS);
    this.hammerFlashMap = new Float32Array(NUM_KEYS);

    // Hammer kinematic visual smoothing for Action View
    this.visualHammerAngle = 0; // 0 = rest, 1 = touching string
    this.visualHammerVel = 0;
    this.visualFeltSquash = 0;
    this.visualDamperLift = 0;
    this.lastFocusTriggerTime = 0;

    // FFT buffers
    this.fftData = null;

    this.rafId = null;
    this.lastTime = performance.now();
    this.phase = 0;

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  setMode(mode) {
    this.mode = mode;
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.width = w;
    this.height = h;
    this.dpr = dpr;
  }

  ingestTelemetry(data) {
    this.telemetry = data;
    this.keyDownMap.fill(0);
    this.keyHeldMap.fill(0);

    // Update focus MIDI if a new hammer strike occurred
    if (data.hammerEvents && data.hammerEvents.length > 0) {
      const latest = data.hammerEvents[data.hammerEvents.length - 1];
      this.focusMidi = latest.midi;
      this.visualHammerAngle = 0.25;
      this.visualHammerVel = 6.0 + latest.velocity * 14.0;
      this.visualFeltSquash = latest.velocity;
      this.lastFocusTriggerTime = performance.now();

      for (const ev of data.hammerEvents) {
        const idx = ev.midi - MIDI_MIN;
        if (idx >= 0 && idx < NUM_KEYS) {
          this.hammerFlashMap[idx] = Math.min(1.0, 0.4 + ev.velocity * 0.8);
        }
      }
    }

    // Decay energy map smoothly & inject current telemetry energy
    for (let i = 0; i < NUM_KEYS; i++) {
      this.keyEnergyMap[i] *= 0.85;
    }

    for (const v of data.activeVoices) {
      const idx = v.midi - MIDI_MIN;
      if (idx >= 0 && idx < NUM_KEYS) {
        this.keyEnergyMap[idx] = Math.max(this.keyEnergyMap[idx], Math.min(1, v.energy * 14));
        if (v.keyDown) this.keyDownMap[idx] = 1;
        if (v.sustainHeld) this.keyHeldMap[idx] = 1;
      }
    }
  }

  start() {
    if (this.rafId !== null) return;
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.phase += dt;
      this.updateAnimations(dt);
      this.render();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  updateAnimations(dt) {
    for (let i = 0; i < NUM_KEYS; i++) {
      this.hammerFlashMap[i] = Math.max(0, this.hammerFlashMap[i] - dt * 3.8);
    }

    // Find focus voice in activeVoices
    const focusVoice = this.telemetry.activeVoices.find((v) => v.midi === this.focusMidi);
    const keyIsDown = focusVoice ? focusVoice.keyDown : false;
    const sustain = this.telemetry.pedals.sustain >= 0.35;

    // Hammer ballistic return simulation for visual feel
    if (this.visualHammerVel > 0) {
      this.visualHammerAngle += this.visualHammerVel * dt;
      if (this.visualHammerAngle >= 1.0) {
        this.visualHammerAngle = 1.0;
        this.visualHammerVel = -Math.abs(this.visualHammerVel) * 0.55;
      }
    } else {
      const restTarget = keyIsDown ? 0.32 : 0.0;
      this.visualHammerAngle += (restTarget - this.visualHammerAngle) * Math.min(1, dt * 14);
      this.visualHammerVel *= 0.85;
    }

    this.visualFeltSquash = Math.max(0, this.visualFeltSquash - dt * 6.5);

    const phys = computeKeyPhysics(this.focusMidi, this.audio.params.stretchTuning);
    const targetDamper = !phys.hasDamper || keyIsDown || sustain || (focusVoice && focusVoice.sustainHeld) ? 1.0 : 0.0;
    this.visualDamperLift += (targetDamper - this.visualDamperLift) * Math.min(1, dt * 16);
  }

  render() {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    const w = this.width;
    const h = this.height;

    // Rich piano lacquer background
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#0a0b0f');
    bgGrad.addColorStop(0.55, '#11131a');
    bgGrad.addColorStop(1, '#090a0e');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    if (this.mode === 'action') {
      this.renderActionMode(ctx, w, h);
    } else if (this.mode === 'harp') {
      this.renderHarpMode(ctx, w, h);
    } else {
      this.renderSpectrumMode(ctx, w, h);
    }

    ctx.restore();
  }

  /**
   * Mode 1: Detailed Cross-Section of Hammer-String Action + Unison Waveguides + Soundboard Bridge
   */
  renderActionMode(ctx, w, h) {
    const phys = computeKeyPhysics(this.focusMidi, this.audio.params.stretchTuning);
    const focusVoice = this.telemetry.activeVoices.find((v) => v.midi === this.focusMidi);
    const energy = focusVoice ? Math.min(1, focusVoice.energy * 16) : this.keyEnergyMap[this.focusMidi - MIDI_MIN];
    const B = phys.inharmonicityB * this.audio.params.stiffnessScale;

    // Subtle grid lines
    ctx.strokeStyle = 'rgba(212, 168, 83, 0.05)';
    ctx.lineWidth = 1;
    for (let x = 40; x < w; x += 60) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    const padX = Math.max(42, w * 0.06);
    const nutX = padX;
    const bridgeX = w - padX * 1.15;
    const stringLen = bridgeX - nutX;
    const strikeX = nutX + stringLen * phys.strikeRatio;
    const stringBaseY = h * 0.42;

    // Draw Soundboard & Bridge structure on right
    const sbGrad = ctx.createLinearGradient(bridgeX - 10, 0, w, 0);
    sbGrad.addColorStop(0, 'rgba(139, 90, 43, 0.15)');
    sbGrad.addColorStop(1, 'rgba(139, 90, 43, 0.4)');
    ctx.fillStyle = sbGrad;
    ctx.fillRect(bridgeX, h * 0.14, w - bridgeX, h * 0.72);

    // Bridge block with acoustic energy glow
    const bridgeGlow = Math.min(1, this.telemetry.bridgeEnergy * 3.5 + energy * 0.6);
    ctx.save();
    ctx.shadowColor = `rgba(240, 185, 80, ${bridgeGlow * 0.8})`;
    ctx.shadowBlur = 18 * bridgeGlow;
    ctx.fillStyle = '#c89b47';
    ctx.beginPath();
    ctx.moveTo(bridgeX - 7, stringBaseY + 26);
    ctx.lineTo(bridgeX + 9, stringBaseY + 26);
    ctx.lineTo(bridgeX + 4, stringBaseY - 4);
    ctx.lineTo(bridgeX - 3, stringBaseY - 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Agraffe / Nut pin on left
    ctx.fillStyle = '#8d96a5';
    ctx.beginPath();
    ctx.arc(nutX, stringBaseY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3c4352';
    ctx.fillRect(nutX - 6, stringBaseY + 5, 12, h * 0.25);

    // Draw Unison Strings (1 to 3 coupled strings with distinct vertical separation & phase detune)
    const numStr = phys.numStrings;
    const detuneScale = this.audio.params.unisonDetune;
    const ampPx = Math.min(34, 4 + energy * 34);

    for (let s = 0; s < numStr; s++) {
      const yOffset = (s - (numStr - 1) * 0.5) * 7;
      const y0 = stringBaseY + yOffset;
      const cents = phys.detuneCents[s] * detuneScale;
      const beatOmega = (cents * 0.18 + (s + 1) * 0.5) * this.phase;
      const stringTimeFreq = 18 + phys.norm * 24;

      const isStruck = !(this.telemetry.pedals.unaCorda > 0.35 && numStr > 1 && s === numStr - 1);

      ctx.save();
      ctx.beginPath();
      const steps = 110;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const x = nutX + u * stringLen;
        // Physical standing + traveling wave superposition with strike-point excitation bulge
        const env = Math.sin(Math.PI * u);
        const mode1 = Math.sin(Math.PI * u) * Math.sin(this.phase * stringTimeFreq + beatOmega);
        const mode2 = 0.45 * Math.sin(2 * Math.PI * u) * Math.sin(this.phase * stringTimeFreq * 2.02 + beatOmega * 1.4);
        const mode3 = 0.22 * Math.sin(3 * Math.PI * u) * Math.sin(this.phase * stringTimeFreq * 3.05);
        const strikeImpulse = this.visualFeltSquash * 11 * Math.exp(-Math.pow((u - phys.strikeRatio) * 14, 2));

        const dy = (mode1 + mode2 + mode3) * ampPx * (isStruck ? 1.0 : 0.45) - strikeImpulse * env;
        const py = y0 + dy;
        if (i === 0) ctx.moveTo(x, py);
        else ctx.lineTo(x, py);
      }

      if (energy > 0.02) {
        ctx.shadowColor = isStruck ? 'rgba(244, 197, 102, 0.7)' : 'rgba(92, 225, 230, 0.5)';
        ctx.shadowBlur = 8;
      }
      ctx.strokeStyle = isStruck
        ? phys.midi <= 41
          ? '#d6894b' // copper wound bass string
          : '#e5ebf5' // steel string
        : 'rgba(92, 225, 230, 0.75)'; // Una corda sympathetic string
      ctx.lineWidth = phys.midi <= 31 ? 2.8 : phys.midi <= 41 ? 2.1 : 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // Strike point guide marker
    ctx.strokeStyle = 'rgba(244, 197, 102, 0.22)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(strikeX, h * 0.16);
    ctx.lineTo(strikeX, h * 0.86);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw Felt Damper (above string, drops onto string when released)
    const damperX = nutX + stringLen * 0.17;
    if (phys.hasDamper) {
      const damperGap = 4 + this.visualDamperLift * 24;
      const damperY = stringBaseY - 12 - damperGap;

      // Damper wire
      ctx.strokeStyle = '#9aa3b2';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(damperX, damperY - 28);
      ctx.lineTo(damperX, damperY);
      ctx.stroke();

      // Wood head + red/white felt wedge
      ctx.fillStyle = '#3a2216';
      ctx.fillRect(damperX - 18, damperY - 8, 36, 9);
      ctx.fillStyle = '#c83e4d';
      ctx.fillRect(damperX - 16, damperY + 1, 32, 4);
      ctx.fillStyle = '#eee6d8';
      ctx.beginPath();
      ctx.moveTo(damperX - 15, damperY + 5);
      ctx.lineTo(damperX + 15, damperY + 5);
      ctx.lineTo(damperX + 11, damperY + 12);
      ctx.lineTo(damperX - 11, damperY + 12);
      ctx.closePath();
      ctx.fill();
    }

    // Draw Hammer Assembly (pivoting shank + mahogany core + compressed wool felt)
    const hammerRestY = stringBaseY + 72;
    const hammerTopY = stringBaseY + 15;
    const hammerCurY = hammerRestY - this.visualHammerAngle * (hammerRestY - hammerTopY);
    const pivotX = strikeX + 110;
    const pivotY = hammerRestY + 14;

    // Shank
    ctx.strokeStyle = '#c8a97e';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pivotX, pivotY);
    ctx.lineTo(strikeX, hammerCurY + 8);
    ctx.stroke();

    // Pivot flange
    ctx.fillStyle = '#d4a853';
    ctx.beginPath();
    ctx.arc(pivotX, pivotY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Hammer felt (oval that squashes horizontally on contact!)
    const squash = this.visualHammerAngle > 0.85 ? this.visualFeltSquash * 4.5 : 0;
    const feltRx = 11 + squash;
    const feltRy = Math.max(8, 16 - squash * 0.8);

    ctx.save();
    ctx.translate(strikeX, hammerCurY);
    // Outer white wool felt
    ctx.fillStyle = this.audio.params.hammerHardness < 0.65 ? '#d8d2c7' : '#f4efe6';
    ctx.beginPath();
    ctx.ellipse(0, 0, feltRx, feltRy, 0, 0, Math.PI * 2);
    ctx.fill();
    // Underfelt (crimson/amber)
    ctx.fillStyle = '#b94136';
    ctx.beginPath();
    ctx.ellipse(0, 3, feltRx * 0.56, feltRy * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    // Mahogany molding core
    ctx.fillStyle = '#5b2c1d';
    ctx.beginPath();
    ctx.ellipse(0, 5, feltRx * 0.34, feltRy * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();

    // Contact force spark glow
    if (this.visualHammerAngle > 0.86 && this.visualFeltSquash > 0.08) {
      ctx.fillStyle = `rgba(255, 210, 110, ${this.visualFeltSquash * 0.75})`;
      ctx.beginPath();
      ctx.arc(0, -feltRy, 10 + this.visualFeltSquash * 14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Physical Telemetry HUD labels inside Canvas
    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#f4c566';
    ctx.fillText(
      `KEY ${phys.name} (MIDI ${phys.midi})  |  f₀ = ${phys.f0.toFixed(2)} Hz (${phys.stretchCents >= 0 ? '+' : ''}${phys.stretchCents.toFixed(1)}¢ stretch)`,
      18,
      24
    );

    ctx.font = '11px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#9aa3b2';
    const damperLabel = phys.hasDamper ? (this.visualDamperLift > 0.5 ? 'DAMPER LIFTED' : 'DAMPED') : 'DAMPERLESS TREBLE';
    ctx.fillText(
      `Strings: ${phys.numStrings}× (${phys.midi <= 41 ? 'Copper Wound' : 'Steel'})  |  B = ${B.toExponential(2)}  |  Strike α = 1/${(1 / phys.strikeRatio).toFixed(1)}  |  ${damperLabel}`,
      18,
      44
    );

    ctx.fillStyle = 'rgba(212, 168, 83, 0.75)';
    ctx.fillText('AGRAFFE / NUT', nutX - 18, stringBaseY - 16);
    ctx.fillText('STRIKE POINT', strikeX - 36, h - 14);
    ctx.fillText('BRIDGE → SOUNDBOARD', bridgeX - 96, h - 14);
  }

  /**
   * Mode 2: Top-down Concert Grand Iron Plate & Cross-Strung 88-String Harp
   */
  renderHarpMode(ctx, w, h) {
    const padL = 36;
    const padR = 36;
    const topY = 24;
    const botY = h - 22;
    const harpW = w - padL - padR;

    // Soundboard wood silhouette
    const woodGrad = ctx.createLinearGradient(0, topY, 0, botY);
    woodGrad.addColorStop(0, '#4f2c15');
    woodGrad.addColorStop(0.5, '#683a1c');
    woodGrad.addColorStop(1, '#3d2010');
    ctx.fillStyle = woodGrad;
    ctx.beginPath();
    ctx.moveTo(padL, botY);
    ctx.lineTo(padL, topY + 20);
    ctx.bezierCurveTo(padL + harpW * 0.25, topY - 8, padL + harpW * 0.5, topY + 12, padL + harpW * 0.72, topY + 70);
    ctx.quadraticCurveTo(padL + harpW * 0.9, topY + 120, padL + harpW, botY - 80);
    ctx.lineTo(padL + harpW, botY);
    ctx.closePath();
    ctx.fill();

    // Gold cast-iron harp frame struts
    ctx.strokeStyle = 'rgba(202, 162, 75, 0.45)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(padL + harpW * 0.34, botY - 4);
    ctx.lineTo(padL + harpW * 0.28, topY + 18);
    ctx.moveTo(padL + harpW * 0.65, botY - 4);
    ctx.lineTo(padL + harpW * 0.61, topY + 58);
    ctx.stroke();

    // Soundboard glow driven by bridge energy
    const sbEnergy = Math.min(1, this.telemetry.bridgeEnergy * 4.0);
    if (sbEnergy > 0.01) {
      const glow = ctx.createRadialGradient(
        padL + harpW * 0.45,
        botY * 0.58,
        10,
        padL + harpW * 0.45,
        botY * 0.58,
        harpW * 0.45
      );
      glow.addColorStop(0, `rgba(255, 198, 95, ${sbEnergy * 0.28})`);
      glow.addColorStop(1, 'rgba(255, 198, 95, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(padL, topY, harpW, botY - topY);
    }

    const sustainActive = this.telemetry.pedals.sustain >= 0.35;

    // Draw 88 string courses (Overstrung: bass 0..27 cross diagonally over tenor)
    for (let i = 0; i < NUM_KEYS; i++) {
      const norm = i / (NUM_KEYS - 1);
      const xStart = padL + 10 + norm * (harpW - 20);
      const yStart = botY - 8;

      let xEnd;
      let yEnd;
      if (i < 26) {
        // Bass overstrung copper strings angle diagonally up-right
        xEnd = xStart + 115 - i * 2.2;
        yEnd = topY + 18 + i * 1.1;
      } else {
        // Tenor & Treble fan smoothly along curved rim
        const t = (i - 26) / (NUM_KEYS - 27);
        xEnd = xStart + (1 - t) * 18;
        yEnd = topY + 26 + Math.pow(t, 1.35) * (botY - topY - 125);
      }

      const e = this.keyEnergyMap[i];
      const flash = this.hammerFlashMap[i];
      const held = this.keyDownMap[i] || this.keyHeldMap[i];

      const vib = e > 0.01 ? Math.sin(this.phase * (35 + norm * 45) + i) * e * 4.5 : 0;

      ctx.save();
      ctx.beginPath();
      const midX = (xStart + xEnd) * 0.5 + vib;
      const midY = (yStart + yEnd) * 0.5;
      ctx.moveTo(xStart, yStart);
      ctx.quadraticCurveTo(midX, midY, xEnd, yEnd);

      if (e > 0.02 || flash > 0.02) {
        ctx.strokeStyle = flash > 0.1
          ? `rgba(255, 232, 150, ${0.7 + flash * 0.3})`
          : held
          ? `rgba(244, 197, 102, ${0.45 + e * 0.55})`
          : `rgba(92, 225, 230, ${0.35 + e * 0.65})`;
        ctx.lineWidth = (i < 26 ? 2.2 : 1.4) + e * 1.8;
        ctx.shadowColor = held ? 'rgba(244, 197, 102, 0.85)' : 'rgba(92, 225, 230, 0.65)';
        ctx.shadowBlur = 10 * Math.max(e, flash);
      } else {
        ctx.strokeStyle =
          i < 26
            ? sustainActive
              ? 'rgba(218, 138, 72, 0.55)'
              : 'rgba(182, 108, 52, 0.42)'
            : sustainActive
            ? 'rgba(215, 225, 240, 0.38)'
            : 'rgba(185, 195, 212, 0.24)';
        ctx.lineWidth = i < 26 ? 1.5 : 0.9;
      }
      ctx.stroke();

      // Strike point flash
      if (flash > 0.05) {
        const sx = xStart + (xEnd - xStart) * 0.12;
        const sy = yStart + (yEnd - yStart) * 0.12;
        ctx.fillStyle = `rgba(255, 230, 140, ${flash})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 3 + flash * 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // HUD
    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#f4c566';
    ctx.fillText(
      `88-KEY OVERSTRUNG HARP  |  Active Voices: ${this.telemetry.activeVoices.length}/32  |  Sustain: ${sustainActive ? 'OPEN (SYMPATHETIC)' : 'DAMPED'}`,
      18,
      22
    );
  }

  /**
   * Mode 3: Real-time Log-Frequency Spectrum + Theoretical Inharmonic Partials Overlay
   */
  renderSpectrumMode(ctx, w, h) {
    const analyser = this.audio.analyser;
    const minFreq = 25;
    const maxFreq = 12000;
    const logMin = Math.log10(minFreq);
    const logMax = Math.log10(maxFreq);

    const padL = 44;
    const padR = 20;
    const padT = 46;
    const padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const freqToX = (f) => padL + ((Math.log10(Math.max(minFreq, f)) - logMin) / (logMax - logMin)) * plotW;

    // Frequency grid lines
    const gridFreqs = [30, 50, 100, 200, 440, 1000, 2000, 4000, 8000];
    ctx.font = '10px "JetBrains Mono", Consolas, monospace';
    for (const gf of gridFreqs) {
      const gx = freqToX(gf);
      ctx.strokeStyle = gf === 440 ? 'rgba(244, 197, 102, 0.2)' : 'rgba(255, 255, 255, 0.06)';
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = '#7e8796';
      ctx.fillText(gf >= 1000 ? `${gf / 1000}k` : `${gf}`, gx - 10, h - 10);
    }

    // Draw theoretical inharmonic overtone markers for focusMidi: f_n = n * f0 * sqrt(1 + B * n^2)
    const phys = computeKeyPhysics(this.focusMidi, this.audio.params.stretchTuning);
    const B = phys.inharmonicityB * this.audio.params.stiffnessScale;

    for (let n = 1; n <= 12; n++) {
      const fHarmonic = n * phys.f0;
      const fInharmonic = n * phys.f0 * Math.sqrt(1 + B * n * n);
      if (fInharmonic > maxFreq) break;

      const xInh = freqToX(fInharmonic);
      const xHarm = freqToX(fHarmonic);

      // Ideal harmonic reference (faint cyan)
      if (n > 1 && Math.abs(xInh - xHarm) > 1.5) {
        ctx.strokeStyle = 'rgba(92, 225, 230, 0.25)';
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(xHarm, padT + 14);
        ctx.lineTo(xHarm, padT + plotH);
        ctx.stroke();
      }

      // Stiff string theoretical partial (gold)
      ctx.strokeStyle = n === 1 ? 'rgba(244, 197, 102, 0.7)' : 'rgba(244, 197, 102, 0.38)';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xInh, padT);
      ctx.lineTo(xInh, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = n === 1 ? '#f4c566' : 'rgba(244, 197, 102, 0.75)';
      ctx.fillText(`n${n}`, xInh - 6, padT + 11);
    }

    // Real-time FFT Spectrum curve
    if (analyser) {
      if (!this.fftData || this.fftData.length !== analyser.frequencyBinCount) {
        this.fftData = new Float32Array(analyser.frequencyBinCount);
      }
      analyser.getFloatFrequencyData(this.fftData);

      const sr = this.audio.getSampleRate();
      const binHz = sr / analyser.fftSize;
      const numBins = this.fftData.length;

      ctx.beginPath();
      ctx.moveTo(padL, padT + plotH);

      const cols = Math.min(480, Math.floor(plotW));
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const f = Math.pow(10, logMin + u * (logMax - logMin));
        const binFloat = f / binHz;
        const b0 = Math.max(0, Math.min(numBins - 2, Math.floor(binFloat)));
        const frac = binFloat - b0;
        const db = this.fftData[b0] * (1 - frac) + this.fftData[b0 + 1] * frac;
        const normDb = Math.max(0, Math.min(1, (db - analyser.minDecibels) / (analyser.maxDecibels - analyser.minDecibels)));
        const x = padL + u * plotW;
        const y = padT + plotH - normDb * plotH;
        ctx.lineTo(x, y);
      }

      ctx.lineTo(padL + plotW, padT + plotH);
      ctx.closePath();

      const fillGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      fillGrad.addColorStop(0, 'rgba(244, 197, 102, 0.52)');
      fillGrad.addColorStop(0.5, 'rgba(92, 225, 230, 0.25)');
      fillGrad.addColorStop(1, 'rgba(92, 225, 230, 0.03)');
      ctx.fillStyle = fillGrad;
      ctx.fill();

      ctx.strokeStyle = '#f4c566';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Header
    const n8Stretch = 1200 * Math.log2(Math.sqrt(1 + B * 64));
    ctx.font = '600 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillStyle = '#f4c566';
    ctx.fillText(
      `ACOUSTIC SPECTRUM (FFT 4096)  |  Overlay: ${midiToNoteName(this.focusMidi)} Inharmonic Partials  |  8th Partial Stretch: +${n8Stretch.toFixed(1)}¢`,
      18,
      24
    );
  }
}
