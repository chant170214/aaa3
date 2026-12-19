/**
 * Real-Time Physical Modeling Piano DSP Engine & AudioWorkletProcessor
 *
 * Implements:
 * 1. Sub-stepped (4x) Nonlinear Hunt-Crossley / Stulov Hammer-String Contact
 * 2. Dual-Segment Bidirectional Digital Waveguides (Strike Point Nut Reflection + Bridge Side)
 * 3. Stiff String Inharmonicity via Tuned Dispersive Allpass Cascades + Exact Phase Compensation
 * 4. Thiran 1st-Order Allpass Fractional Delays
 * 5. Multi-String Unison Bridge Coupling (Emergent Two-Stage Decay)
 * 6. Sympathetic String Resonance Coupling Bus
 * 7. Modal Spruce Soundboard Filter Bank + Lid Acoustic Filter
 * 8. 8-Channel Householder Feedback Delay Network (FDN) Concert Hall Reverb
 * 9. Action / Damper / Pedal Mechanical Noises
 *
 * Zero dynamic allocation inside processSample() for glitch-free real-time audio.
 */

import {
  MIDI_MIN,
  MIDI_MAX,
  NUM_KEYS,
  DEFAULT_PARAMS,
  computeKeyPhysics,
} from './physics-constants.js';

const MAX_VOICES = 32;
const MAX_STRINGS_PER_VOICE = 3;
const DELAY_BUFFER_SIZE = 4096; // Power of 2; handles down to ~11.7Hz @ 48kHz
const DELAY_BUFFER_MASK = DELAY_BUFFER_SIZE - 1;
const NUT_BUFFER_SIZE = 1024;
const NUT_BUFFER_MASK = NUT_BUFFER_SIZE - 1;
const MAX_DISP_STAGES = 4;
const SUBSTEPS = 4;

/**
 * Exact 1st-order allpass coefficient a giving phase delay `tau` (samples) at angular frequency `omega`.
 * Reduces to Thiran formula (1 - tau)/(1 + tau) as omega -> 0, and stays phase-exact up to treble frequencies.
 * @param {number} tau
 * @param {number} omega
 * @returns {number}
 */
function exactFractionalAllpassCoeff(tau, omega) {
  if (omega < 1e-4) {
    return (1 - tau) / (1 + tau);
  }
  const num = Math.sin(0.5 * (1 - tau) * omega);
  const den = Math.sin(0.5 * (1 + tau) * omega);
  if (Math.abs(den) < 1e-8) return 0;
  const a = num / den;
  return Math.max(-0.65, Math.min(0.65, a));
}

/**
 * Helper to compute phase delay (in samples) of 1st-order allpass H(z) = (a + z^-1)/(1 + a*z^-1)
 * at normalized angular frequency omega (rad/sample).
 * @param {number} a
 * @param {number} omega
 * @returns {number}
 */
function allpassPhaseDelay(a, omega) {
  if (omega < 1e-5) {
    return (1 - a) / (1 + a);
  }
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  // Numerator: (a + cosW) - j*sinW
  const numRe = a + cosW;
  const numIm = -sinW;
  // Denominator: (1 + a*cosW) - j*(a*sinW)
  const denRe = 1 + a * cosW;
  const denIm = -a * sinW;
  const denMag2 = denRe * denRe + denIm * denIm;
  const re = (numRe * denRe + numIm * denIm) / denMag2;
  const im = (numIm * denRe - numRe * denIm) / denMag2;
  let phase = Math.atan2(im, re);
  if (phase > 0) phase -= 2 * Math.PI;
  return -phase / omega;
}

/**
 * Compute phase delay (in samples) of 1-pole lowpass H(z) = (1 - c)/(1 - c*z^-1)
 * at normalized angular frequency omega (rad/sample).
 * @param {number} c
 * @param {number} omega
 * @returns {number}
 */
function lowpassPhaseDelay(c, omega) {
  if (c <= 0) return 0;
  if (omega < 1e-5) {
    return c / (1 - c);
  }
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const denRe = 1 - c * cosW;
  const denIm = c * sinW;
  const phase = Math.atan2(-denIm, denRe);
  return -phase / omega;
}

/**
 * Pre-allocated single string waveguide structure.
 */
class StringWaveguide {
  constructor() {
    this.nutBuf = new Float32Array(NUT_BUFFER_SIZE);
    this.bridgeBuf = new Float32Array(DELAY_BUFFER_SIZE);
    this.nutWrite = 0;
    this.bridgeWrite = 0;

    // Integer & fractional delay params
    this.nutIntDelay = 2;
    this.nutApCoeff = 0;
    this.nutApX1 = 0;
    this.nutApY1 = 0;

    this.bridgeIntDelay = 20;
    this.bridgeApCoeff = 0;
    this.bridgeApX1 = 0;
    this.bridgeApY1 = 0;

    // Dispersive allpass cascade states
    this.dispStages = 0;
    this.dispCoeff = 0;
    this.dispX1 = new Float32Array(MAX_DISP_STAGES);
    this.dispY1 = new Float32Array(MAX_DISP_STAGES);

    // Loop loss filter state
    this.lossState = 0;
    this.lossCoeff = 0.08;
    this.baseLoopGain = 0.9999;
    this.damperGain = 1.0;

    // DC blocker state (mild highpass on output tap)
    this.dcX1 = 0;
    this.dcY1 = 0;

    // Physical properties
    this.impedance = 1.0;
    this.lastBridgeIn = 0;
    this.lastNutReturn = 0;
    this.lastBridgeReturn = 0;
    this.active = false;
    this.struck = true;
    this.energy = 0;
  }

  reset() {
    this.nutBuf.fill(0);
    this.bridgeBuf.fill(0);
    this.nutWrite = 0;
    this.bridgeWrite = 0;
    this.nutApX1 = 0;
    this.nutApY1 = 0;
    this.bridgeApX1 = 0;
    this.bridgeApY1 = 0;
    this.dispX1.fill(0);
    this.dispY1.fill(0);
    this.lossState = 0;
    this.dcX1 = 0;
    this.dcY1 = 0;
    this.lastBridgeIn = 0;
    this.lastNutReturn = 0;
    this.lastBridgeReturn = 0;
    this.energy = 0;
    this.active = false;
  }

  /**
   * Configure string tuning, dispersion, and losses.
   */
  configure(freq, sampleRate, strikeRatio, inharmonicityB, lossCoeff, decayBase, impedance) {
    this.impedance = impedance;
    this.lossCoeff = Math.max(0.0001, Math.min(0.45, lossCoeff));
    this.baseLoopGain = decayBase;

    const P = sampleRate / Math.max(20.0, freq);
    const omega0 = (2 * Math.PI) / P;

    // 1. Nut segment delay: tauA = alpha * P, clamped to safe minimum
    const tauA = Math.max(1.5, Math.min(P * 0.35, strikeRatio * P));
    const intA = Math.max(1, Math.floor(tauA - 0.5));
    const fracA = tauA - intA; // in [0.5, 1.5)
    this.nutIntDelay = intA;
    this.nutApCoeff = exactFractionalAllpassCoeff(fracA, omega0);

    // 2. Bridge segment total target delay
    const tauB = Math.max(3.0, P - tauA);

    // 3. Dispersion filter design (Rauhala-Valimaki)
    // Scale dispersion coefficient smoothly based on B and period P
    const lpDelay = lowpassPhaseDelay(this.lossCoeff, omega0);

    let stages = 0;
    let dispA = 0;

    if (inharmonicityB > 1e-6 && tauB > 6.5) {
      // Target dispersion coefficient measure
      const targetTerm = (inharmonicityB * P * P * P) / (8 * Math.PI * Math.PI);
      stages = P > 60 ? 4 : P > 28 ? 3 : P > 14 ? 2 : 1;

      // Solve approximately for negative a_d in [-0.62, 0]
      // f(m) = m*(1+m)/(3*(1-m)^3) where m = -a_d
      const perStage = targetTerm / stages;
      // Binary search for m in [0, 0.62]
      let lo = 0.0;
      let hi = 0.62;
      for (let iter = 0; iter < 12; iter++) {
        const mid = 0.5 * (lo + hi);
        const val = (mid * (1 + mid)) / (3 * Math.pow(1 - mid, 3));
        if (val < perStage) lo = mid;
        else hi = mid;
      }
      dispA = -0.5 * (lo + hi);

      // Ensure dispersion + loss leaves >= 1.5 samples for fractional + integer delay
      while (stages > 0) {
        const dispDelay = stages * allpassPhaseDelay(dispA, omega0);
        if (tauB - lpDelay - dispDelay >= 1.55) {
          break;
        }
        if (Math.abs(dispA) > 0.15) {
          dispA *= 0.72;
        } else {
          stages--;
        }
      }
    }

    this.dispStages = stages;
    this.dispCoeff = stages > 0 ? dispA : 0;

    const totalDispDelay = stages > 0 ? stages * allpassPhaseDelay(dispA, omega0) : 0;
    const tauRem = Math.max(1.5, tauB - lpDelay - totalDispDelay);

    const intB = Math.max(1, Math.floor(tauRem - 0.5));
    const fracB = tauRem - intB; // in [0.5, 1.5)
    this.bridgeIntDelay = intB;
    this.bridgeApCoeff = exactFractionalAllpassCoeff(fracB, omega0);
  }
}

/**
 * Pre-allocated Voice representing 1 piano key (up to 3 coupled strings + hammer + damper).
 */
class PianoVoice {
  constructor() {
    this.strings = [];
    for (let i = 0; i < MAX_STRINGS_PER_VOICE; i++) {
      this.strings.push(new StringWaveguide());
    }
    this.active = false;
    this.midi = 60;
    this.f0 = 440;
    this.norm = 0.5;
    this.velocity = 0;
    this.numStrings = 3;
    this.keyDown = false;
    this.sustainHeld = false;
    this.sostenutoHeld = false;
    this.hasDamper = true;
    this.damperAmount = 0; // 0 = lifted (open), 1 = damped
    this.age = 0;

    // Hammer state (nonlinear Hunt-Crossley / Stulov)
    this.hammerActive = false;
    this.hammerY = 0;
    this.hammerV = 0;
    this.stringContactY = 0;
    this.hammerMass = 1.0;
    this.hammerStiffness = 0.5;
    this.hammerExponent = 2.4;
    this.hammerHysteresis = 0.12;
    this.hammerSamplesElapsed = 0;
    this.lastHammerForce = 0;
    this.prevHammerForce = 0;
    this.hammerLp = 0;
    this.hammerLp2 = 0;
    this.hammerStruckCount = 3;

    // Attack wooden thump & felt transient envelopes (0..18ms)
    this.attackBodyEnv = 0;
    this.attackBodyLp = 0;
    this.attackClickEnv = 0;
    this.attackClickHpX1 = 0;
    this.attackClickHpY1 = 0;

    // Stereo panning gains
    this.panL = 0.707;
    this.panR = 0.707;

    // Mechanical burst noise (key-bottom thud / damper release)
    this.mechEnv = 0;
    this.mechDecay = 0.992;
    this.mechLp = 0;
    this.mechCutoff = 0.15;
    this.mechAmp = 0;

    // Telemetry metrics
    this.energy = 0;
    this.lastDisplacement = 0;
  }

  reset() {
    this.active = false;
    this.keyDown = false;
    this.sustainHeld = false;
    this.sostenutoHeld = false;
    this.hammerActive = false;
    this.hammerY = 0;
    this.hammerV = 0;
    this.stringContactY = 0;
    this.lastHammerForce = 0;
    this.prevHammerForce = 0;
    this.hammerLp = 0;
    this.hammerLp2 = 0;
    this.attackBodyEnv = 0;
    this.attackBodyLp = 0;
    this.attackClickEnv = 0;
    this.attackClickHpX1 = 0;
    this.attackClickHpY1 = 0;
    this.mechEnv = 0;
    this.energy = 0;
    this.lastDisplacement = 0;
    for (let i = 0; i < MAX_STRINGS_PER_VOICE; i++) {
      this.strings[i].reset();
    }
  }
}

/**
 * 2nd-order Biquad Bandpass/Peak filter for modal Soundboard modeling.
 */
class ModalResonator {
  constructor() {
    this.b0 = 0;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.x1L = 0;
    this.x2L = 0;
    this.y1L = 0;
    this.y2L = 0;
    this.x1R = 0;
    this.x2R = 0;
    this.y1R = 0;
    this.y2R = 0;
    this.gain = 1.0;
  }

  configureBandpass(freq, q, gain, sampleRate) {
    const w0 = (2 * Math.PI * Math.min(freq, sampleRate * 0.45)) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const cosW0 = Math.cos(w0);
    const a0 = 1 + alpha;

    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
    this.gain = gain;
  }

  processL(x) {
    const y = this.b0 * x + this.b1 * this.x1L + this.b2 * this.x2L - this.a1 * this.y1L - this.a2 * this.y2L;
    this.x2L = this.x1L;
    this.x1L = x;
    this.y2L = this.y1L;
    this.y1L = y;
    return y * this.gain;
  }

  processR(x) {
    const y = this.b0 * x + this.b1 * this.x1R + this.b2 * this.x2R - this.a1 * this.y1R - this.a2 * this.y2R;
    this.x2R = this.x1R;
    this.x1R = x;
    this.y2R = this.y1R;
    this.y1R = y;
    return y * this.gain;
  }
}

/**
 * Complete Piano Physical Modeling DSP Engine.
 * Can run inside AudioWorkletProcessor or standalone in Node.js for testing.
 */
export class PianoDSPEngine {
  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.params = { ...DEFAULT_PARAMS };

    // Pre-allocate voice pool
    this.voices = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices.push(new PianoVoice());
    }

    // Precompute physics table for all 88 keys
    this.keyTable = new Array(NUM_KEYS);
    this.rebuildKeyTable();

    // Pedals
    this.sustainPedal = 0; // 0..1
    this.sostenutoPedal = 0;
    this.unaCordaPedal = 0;

    // Sympathetic resonance bus state
    this.sympBusState = 0;
    this.sympLpState = 0;
    this.sympHpX1 = 0;
    this.sympHpY1 = 0;

    // Lid filter state (1-pole lowpass L/R)
    this.lidLpL = 0;
    this.lidLpR = 0;
    this.lidCoeff = 0.08;

    // Soundboard radiation presence high-shelf filter state (~1800Hz)
    this.radLpL = 0;
    this.radLpR = 0;
    this.radCoeff = Math.exp((-2 * Math.PI * 1800) / sampleRate);

    // Stereo Soundboard Early Reflections (asymmetric L/R acoustic box decorrelation + allpass)
    this.erBufferSize = 2048;
    this.erMask = this.erBufferSize - 1;
    this.erBufL = new Float32Array(this.erBufferSize);
    this.erBufR = new Float32Array(this.erBufferSize);
    this.erWritePtr = 0;
    this.erTap1L = Math.max(8, Math.round(0.0043 * sampleRate));
    this.erTap2L = Math.max(16, Math.round(0.0101 * sampleRate));
    this.erTap1R = Math.max(8, Math.round(0.0071 * sampleRate));
    this.erTap2R = Math.max(16, Math.round(0.0137 * sampleRate));
    this.erTap3 = Math.max(24, Math.round(0.0168 * sampleRate));
    this.erLpL = 0;
    this.erLpR = 0;
    this.erApX1 = 0;
    this.erApY1 = 0;
    this.stereoApX1 = 0;
    this.stereoApY1 = 0;

    // Soundboard modal bank (7 characteristic spruce plate resonances)
    this.boardModes = [
      new ModalResonator(),
      new ModalResonator(),
      new ModalResonator(),
      new ModalResonator(),
      new ModalResonator(),
      new ModalResonator(),
      new ModalResonator(),
    ];
    this.configureSoundboard();

    // 8-channel Householder FDN Reverb
    const baseDelays = [1297, 1543, 1811, 2111, 2447, 2791, 3167, 3557];
    const srRatio = sampleRate / 48000;
    this.fdnDelays = baseDelays.map((d) => Math.max(64, Math.round(d * srRatio)));
    this.fdnMaxDelay = 8192;
    this.fdnMask = this.fdnMaxDelay - 1;
    this.fdnBuffers = [];
    this.fdnWritePtrs = new Int32Array(8);
    this.fdnLpStates = new Float32Array(8);
    for (let c = 0; c < 8; c++) {
      this.fdnBuffers.push(new Float32Array(this.fdnMaxDelay));
    }

    // Output DC blockers
    this.outDcX1L = 0;
    this.outDcY1L = 0;
    this.outDcX1R = 0;
    this.outDcY1R = 0;

    // Pedal mechanical noise burst
    this.pedalNoiseEnv = 0;
    this.pedalNoiseLp = 0;

    // Fast deterministic PRNG for mechanical noise (xorshift32)
    this.rngState = 0x12345678;

    // Sample counter & telemetry accumulation
    this.sampleCount = 0;
    this.bridgeEnergyAccum = 0;
    this.recentHammerEvents = [];

    // Update derived filter coefficients
    this.updateLidCoeff();
  }

  nextNoise() {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x >>> 0) / 2147483648.0 - 1.0;
  }

  rebuildKeyTable() {
    const stretch = this.params.stretchTuning;
    for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
      this.keyTable[midi - MIDI_MIN] = computeKeyPhysics(midi, stretch);
    }
  }

  configureSoundboard() {
    const sr = this.sampleRate;
    const modes = [
      [95, 2.6, 0.20],   // Tight low-end body
      [210, 3.2, 0.22],  // Warm tenor resonance
      [460, 4.0, 0.18],  // Clear spruce midrange
      [1050, 4.2, 0.18], // Natural core presence
      [2300, 3.8, 0.24], // Transparent attack contour
      [4200, 3.2, 0.22], // Crystal treble brilliance
      [6800, 2.8, 0.16], // Air & delicate shimmer
    ];
    for (let i = 0; i < 7; i++) {
      this.boardModes[i].configureBandpass(modes[i][0], modes[i][1], modes[i][2], sr);
    }
  }

  updateLidCoeff() {
    // Lid 0 (closed) -> ~1600 Hz; lid >= 0.95 -> transparent full brilliance
    const lid = Math.max(0, Math.min(1, this.params.lidPosition));
    if (lid >= 0.95) {
      this.lidCoeff = 0;
      return;
    }
    const cutoff = 1600 * Math.pow(14.0, lid);
    const w = (2 * Math.PI * Math.min(cutoff, this.sampleRate * 0.45)) / this.sampleRate;
    this.lidCoeff = Math.exp(-w);
  }

  updateParams(partialParams) {
    const prevStretch = this.params.stretchTuning;
    const prevStiffness = this.params.stiffnessScale;
    const prevDetune = this.params.unisonDetune;

    Object.assign(this.params, partialParams);
    this.updateLidCoeff();

    if (
      this.params.stretchTuning !== prevStretch ||
      this.params.stiffnessScale !== prevStiffness ||
      this.params.unisonDetune !== prevDetune
    ) {
      this.rebuildKeyTable();
      // Retune currently active voices seamlessly
      for (let i = 0; i < MAX_VOICES; i++) {
        const v = this.voices[i];
        if (v.active) {
          this.configureVoiceStrings(v);
        }
      }
    }
  }

  configureVoiceStrings(voice) {
    const phys = this.keyTable[voice.midi - MIDI_MIN];
    const B = phys.inharmonicityB * this.params.stiffnessScale;
    const detuneScale = this.params.unisonDetune;

    for (let s = 0; s < voice.numStrings; s++) {
      const cents = phys.detuneCents[s] * detuneScale;
      const strFreq = phys.f0 * Math.pow(2, cents / 1200);
      // Slight natural impedance variation per string
      const z = phys.stringImpedance * (1 + (s - 1) * 0.015);
      voice.strings[s].configure(
        strFreq,
        this.sampleRate,
        phys.strikeRatio,
        B,
        phys.lossCoeff,
        phys.decayBase,
        z
      );
    }
  }

  /**
   * Find an existing voice for midi note or steal oldest/quietest voice.
   */
  allocateVoice(midi) {
    // 1. Reuse same MIDI note if already active (single string re-strike behavior like real key!)
    for (let i = 0; i < MAX_VOICES; i++) {
      if (this.voices[i].active && this.voices[i].midi === midi) {
        return { voice: this.voices[i], isRetrigger: true };
      }
    }
    // 2. Find inactive slot
    for (let i = 0; i < MAX_VOICES; i++) {
      if (!this.voices[i].active) {
        return { voice: this.voices[i], isRetrigger: false };
      }
    }
    // 3. Steal voice with lowest priority (prefer damped/released voices with lowest energy)
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      const holdBonus = v.keyDown ? 100.0 : v.sustainHeld || v.sostenutoHeld ? 10.0 : 0.0;
      const score = holdBonus + v.energy * 1000.0 - v.age * 0.00001;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    this.voices[bestIdx].reset();
    return { voice: this.voices[bestIdx], isRetrigger: false };
  }

  noteOn(midi, velocity = 0.75) {
    if (midi < MIDI_MIN || midi > MIDI_MAX) return;
    const vel = Math.max(0.01, Math.min(1.0, velocity));
    const phys = this.keyTable[midi - MIDI_MIN];

    const { voice, isRetrigger } = this.allocateVoice(midi);
    if (!isRetrigger) {
      voice.reset();
    }

    voice.active = true;
    voice.midi = midi;
    voice.f0 = phys.f0;
    voice.norm = phys.norm;
    voice.velocity = vel;
    voice.numStrings = phys.numStrings;
    voice.keyDown = true;
    voice.sustainHeld = this.sustainPedal >= 0.35;
    voice.hasDamper = phys.hasDamper;
    voice.damperAmount = 0;
    voice.age = 0;

    // Constant-power panning scaled by lid openness
    const lidWidth = 0.55 + 0.45 * this.params.lidPosition;
    const pan = Math.max(-0.9, Math.min(0.9, phys.pan * lidWidth));
    const angle = (pan + 1) * 0.25 * Math.PI;
    voice.panL = Math.cos(angle);
    voice.panR = Math.sin(angle);

    // Configure strings (even on retrigger to respect current tuning/params, without wiping buffers!)
    for (let s = 0; s < MAX_STRINGS_PER_VOICE; s++) {
      voice.strings[s].active = s < voice.numStrings;
    }
    this.configureVoiceStrings(voice);

    // Una Corda (soft pedal): shifts action sideways so hammer strikes 1 fewer string (or muted edge)
    const unaCordaActive = this.unaCordaPedal > 0.35;
    if (unaCordaActive && voice.numStrings > 1) {
      voice.hammerStruckCount = voice.numStrings - 1;
    } else {
      voice.hammerStruckCount = voice.numStrings;
    }
    for (let s = 0; s < voice.numStrings; s++) {
      voice.strings[s].struck = s < voice.hammerStruckCount;
    }

    // Initialize nonlinear hammer motion
    // Velocity curve: silent key press (vel < 0.05) barely excites hammer -> allows silent sympathetic key holding!
    const effVel = vel < 0.05 ? 0.002 : Math.pow(vel, 1.38);
    const hardness = this.params.hammerHardness * (unaCordaActive ? 0.62 : 1.0);

    voice.hammerActive = true;
    voice.hammerY = 0;
    // Initial velocity scaled so contact durations match physical 0.8-3.0ms measurements
    voice.hammerV = effVel * (2.2 + 1.6 * phys.norm);
    voice.stringContactY = 0;
    voice.hammerMass = phys.hammerMass;
    voice.hammerStiffness = phys.hammerStiffness * hardness * (1.0 + 0.65 * vel);
    voice.hammerExponent = phys.hammerExponent;
    voice.hammerHysteresis = phys.hammerHysteresis;
    voice.hammerSamplesElapsed = 0;
    voice.lastHammerForce = 0;
    voice.prevHammerForce = 0;
    voice.hammerLp = 0;
    voice.hammerLp2 = 0;

    // Crystal attack felt transient & warm 50-250Hz wooden hammer body impact (0..18ms)
    const atkScale = (vel < 0.05 ? 0.0 : Math.pow(vel, 1.32)) * (unaCordaActive ? 0.55 : 1.0);
    voice.attackBodyEnv = atkScale * (0.022 + 0.016 * (1.0 - phys.norm));
    voice.attackClickEnv = atkScale * (0.012 + 0.022 * this.params.hammerHardness) * (0.45 + 0.55 * phys.norm);

    // Mechanical key-bottom thud & felt action noise
    voice.mechEnv = (0.008 + 0.028 * vel * vel) * this.params.mechanicalNoise;
    voice.mechCutoff = 0.08 + 0.14 * phys.norm;
    voice.mechDecay = 0.988;
    voice.mechAmp = 1.0;

    // Record telemetry event
    if (this.recentHammerEvents.length < 16) {
      this.recentHammerEvents.push({
        midi,
        velocity: vel,
        time: this.sampleCount / this.sampleRate,
      });
    }
  }

  noteOff(midi) {
    if (midi < MIDI_MIN || midi > MIDI_MAX) return;
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (v.active && v.midi === midi) {
        v.keyDown = false;
        // Subtle damper landing thud if damper actually drops now
        if (v.hasDamper && !v.sustainHeld && !v.sostenutoHeld) {
          v.mechEnv = Math.max(v.mechEnv, 0.005 * this.params.mechanicalNoise);
          v.mechCutoff = 0.05;
          v.mechDecay = 0.994;
        }
      }
    }
  }

  setPedal(type, value) {
    const val = Math.max(0, Math.min(1, value));
    if (type === 'sustain') {
      const wasDown = this.sustainPedal >= 0.35;
      const isDown = val >= 0.35;
      if (wasDown !== isDown) {
        this.pedalNoiseEnv = Math.max(this.pedalNoiseEnv, 0.012 * this.params.mechanicalNoise);
      }
      this.sustainPedal = val;
      for (let i = 0; i < MAX_VOICES; i++) {
        const v = this.voices[i];
        if (!v.active) continue;
        if (isDown) {
          if (v.keyDown) v.sustainHeld = true;
          // On a real piano, pressing sustain lifts ALL dampers, even ringing voices
          v.sustainHeld = true;
        } else {
          v.sustainHeld = false;
        }
      }
    } else if (type === 'sostenuto') {
      const wasDown = this.sostenutoPedal >= 0.35;
      const isDown = val >= 0.35;
      if (!wasDown && isDown) {
        // Latch only voices whose keys are currently held down
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active && v.keyDown) {
            v.sostenutoHeld = true;
          }
        }
        this.pedalNoiseEnv = Math.max(this.pedalNoiseEnv, 0.009 * this.params.mechanicalNoise);
      } else if (wasDown && !isDown) {
        for (let i = 0; i < MAX_VOICES; i++) {
          this.voices[i].sostenutoHeld = false;
        }
        this.pedalNoiseEnv = Math.max(this.pedalNoiseEnv, 0.009 * this.params.mechanicalNoise);
      }
      this.sostenutoPedal = val;
    } else if (type === 'unaCorda') {
      const wasDown = this.unaCordaPedal >= 0.35;
      const isDown = val >= 0.35;
      if (wasDown !== isDown) {
        this.pedalNoiseEnv = Math.max(this.pedalNoiseEnv, 0.007 * this.params.mechanicalNoise);
      }
      this.unaCordaPedal = val;
    }
  }

  panic() {
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices[i].reset();
    }
    this.sympBusState = 0;
    this.sympLpState = 0;
    this.sympHpX1 = 0;
    this.sympHpY1 = 0;
    this.lidLpL = 0;
    this.lidLpR = 0;
    this.radLpL = 0;
    this.radLpR = 0;
    this.erBufL.fill(0);
    this.erBufR.fill(0);
    this.erLpL = 0;
    this.erLpR = 0;
    this.erApX1 = 0;
    this.erApY1 = 0;
    this.stereoApX1 = 0;
    this.stereoApY1 = 0;
    for (let c = 0; c < 8; c++) {
      this.fdnBuffers[c].fill(0);
      this.fdnLpStates[c] = 0;
    }
  }

  /**
   * Process one stereo sample pair. Writes [left, right] into outPair array.
   * @param {Float32Array} outPair
   */
  processSample(outPair) {
    const dtSub = 1.0 / (this.sampleRate * SUBSTEPS);
    // Scale time step into normalized mechanical solver units (1ms ~ 1.0 unit)
    const dtMech = dtSub * 1000.0;

    let sumL = 0;
    let sumR = 0;
    let totalBridgeOut = 0;

    // Pre-filtered sympathetic resonance excitation from previous sample
    const sympSignal = this.sympBusState * (0.0018 * this.params.sympatheticResonance);

    for (let vIdx = 0; vIdx < MAX_VOICES; vIdx++) {
      const voice = this.voices[vIdx];
      if (!voice.active) continue;

      voice.age++;

      // 1. Update damper state
      const held = voice.keyDown || voice.sustainHeld || voice.sostenutoHeld || !voice.hasDamper;
      const targetDamper = held ? 0.0 : 1.0;
      voice.damperAmount += (targetDamper - voice.damperAmount) * 0.0045;
      const damperPerString = 1.0 - voice.damperAmount * 0.038;

      const numStr = voice.numStrings;
      let zSum = 0;
      let bridgeWeightedSum = 0;
      let totalNutReturn = 0;
      let totalBridgeReturn = 0;

      // 2. Read waveguide ends (Nut return & Bridge incoming)
      for (let s = 0; s < numStr; s++) {
        const str = voice.strings[s];
        zSum += str.impedance;

        // Read nut delay line + Thiran AP
        const nutReadIdx = (str.nutWrite - str.nutIntDelay) & NUT_BUFFER_MASK;
        const nutRaw = str.nutBuf[nutReadIdx];
        const aN = str.nutApCoeff;
        const nutApOut = aN * nutRaw + str.nutApX1 - aN * str.nutApY1;
        str.nutApX1 = nutRaw;
        str.nutApY1 = nutApOut;
        // Nut reflection inverts velocity wave (-1)
        const nutReturn = -nutApOut;
        str.lastNutReturn = nutReturn;
        totalNutReturn += nutReturn;

        // Read bridge delay line + Thiran AP
        const brReadIdx = (str.bridgeWrite - str.bridgeIntDelay) & DELAY_BUFFER_MASK;
        const brRaw = str.bridgeBuf[brReadIdx];
        const aB = str.bridgeApCoeff;
        const brApOut = aB * brRaw + str.bridgeApX1 - aB * str.bridgeApY1;
        str.bridgeApX1 = brRaw;
        str.bridgeApY1 = brApOut;

        // Dispersive allpass cascade (high frequencies travel faster -> inharmonicity)
        let dispOut = brApOut;
        const dStages = str.dispStages;
        if (dStages > 0) {
          const da = str.dispCoeff;
          for (let k = 0; k < dStages; k++) {
            const y = da * dispOut + str.dispX1[k] - da * str.dispY1[k];
            str.dispX1[k] = dispOut;
            str.dispY1[k] = y;
            dispOut = y;
          }
        }

        // 1-pole lowpass + base decay + damper loss
        const lc = str.lossCoeff + voice.damperAmount * 0.22;
        const effLc = lc > 0.65 ? 0.65 : lc;
        const lpOut = (1 - effLc) * dispOut + effLc * str.lossState;
        str.lossState = lpOut;

        const bridgeIncoming = lpOut * str.baseLoopGain * damperPerString;
        str.lastBridgeIn = bridgeIncoming;
        bridgeWeightedSum += str.impedance * bridgeIncoming;
      }

      // 3. Bridge impedance junction (causes two-stage decay & soundboard coupling)
      // Bridge impedance ~1200x string impedance yields clear 0.0-0.4s prompt decay followed by long unison aftersound
      const zBridge = 1200.0 * (zSum / numStr);
      const sympDrive = held ? sympSignal : 0.0;
      const vBridge = (2.0 * bridgeWeightedSum + sympDrive * zBridge) / (zBridge + zSum);

      // Bridge force delivered to soundboard (F_bridge = Z_bridge * v_bridge)
      const bridgeForce = (vBridge - sympDrive) * zBridge * 0.34;
      totalBridgeOut += bridgeForce;

      // Reflect back into each string's bridge-to-hammer path
      for (let s = 0; s < numStr; s++) {
        const str = voice.strings[s];
        const vReflected = vBridge - str.lastBridgeIn;
        str.lastBridgeReturn = vReflected;
        totalBridgeReturn += vReflected;
      }

      // 4. Nonlinear Hammer-String Contact Solver (4x Sub-stepping)
      let hammerForceAvg = 0;
      if (voice.hammerActive) {
        const avgReturn = (totalNutReturn + totalBridgeReturn) / numStr;
        const effZ = zSum * 2.0;

        for (let sub = 0; sub < SUBSTEPS; sub++) {
          const compression = voice.hammerY - voice.stringContactY;
          let force = 0;
          if (compression > 0) {
            const vString = avgReturn + voice.lastHammerForce / effZ;
            const vRel = voice.hammerV - vString;
            const hyst = 1.0 + voice.hammerHysteresis * vRel;
            const clampedHyst = hyst < 0.2 ? 0.2 : hyst > 2.8 ? 2.8 : hyst;
            force =
              voice.hammerStiffness *
              Math.pow(compression, voice.hammerExponent) *
              clampedHyst;
            if (force > 45.0) force = 45.0;

            // Advance string displacement at contact point during contact
            voice.stringContactY += (avgReturn + force / effZ) * dtMech * 0.28;
          }

          voice.lastHammerForce = force;
          hammerForceAvg += force;

          // Symplectic Euler integration of hammer mass
          voice.hammerV -= (force / voice.hammerMass) * dtMech;
          voice.hammerY += voice.hammerV * dtMech;
        }

        hammerForceAvg *= 0.25;
        voice.hammerSamplesElapsed++;

        // Release hammer once it rebounds clear of string
        if (
          (voice.hammerY < voice.stringContactY - 0.02 && voice.hammerV < 0) ||
          voice.hammerSamplesElapsed > 480
        ) {
          voice.hammerActive = false;
          voice.lastHammerForce = 0;
        }
      }

      // 5. Write outgoing waves at strike point back into Nut & Bridge buffers
      // Pitch-proportional 2-stage hammer integration restores natural 1/n fundamental dominance across all 88 keys
      const lpRate = Math.min(0.45, (2 * Math.PI * voice.f0 * 0.42) / this.sampleRate);
      voice.hammerLp += (hammerForceAvg - voice.hammerLp) * lpRate;
      voice.hammerLp2 += (voice.hammerLp - voice.hammerLp2) * lpRate;
      const forceDiff = hammerForceAvg - voice.prevHammerForce;
      voice.prevHammerForce = voice.hammerActive ? hammerForceAvg : 0;
      const edgeBoost =
        (0.28 + 0.72 * voice.velocity * this.params.hammerHardness) *
        (this.unaCordaPedal > 0.35 ? 0.5 : 1.0);
      const hammerExc =
        voice.hammerLp2 * (2.6 + 1.4 * voice.norm) +
        hammerForceAvg * (0.20 * (1.0 - 0.65 * voice.norm)) +
        forceDiff * edgeBoost;
      const struckCount = Math.max(1, voice.hammerStruckCount);
      const registerGain = 3.2 - 2.3 * Math.pow(voice.norm, 1.35);
      const hammerVelInject = (hammerExc / (2.0 * (zSum / numStr) * struckCount)) * 0.26 * registerGain;

      let voiceEnergy = 0;
      let dispSum = 0;

      for (let s = 0; s < numStr; s++) {
        const str = voice.strings[s];
        const inject = str.struck ? hammerVelInject : 0.0;

        // Wave traveling toward nut = wave returning from bridge + hammer excitation
        const toNut = str.lastBridgeReturn + inject;
        // Wave traveling toward bridge = wave returning from nut + hammer excitation
        const toBridge = str.lastNutReturn + inject;

        str.nutBuf[str.nutWrite] = toNut;
        str.nutWrite = (str.nutWrite + 1) & NUT_BUFFER_MASK;

        str.bridgeBuf[str.bridgeWrite] = toBridge;
        str.bridgeWrite = (str.bridgeWrite + 1) & DELAY_BUFFER_MASK;

        const absB = Math.abs(str.lastBridgeIn);
        str.energy = str.energy * 0.992 + absB * 0.008;
        voiceEnergy += str.energy;
        dispSum += str.lastBridgeIn;
      }

      voice.energy = voiceEnergy;
      voice.lastDisplacement = dispSum / numStr;

      // 6. Mechanical key/damper noise + wooden hammer body & crystal felt attack transients
      let mechSample = 0;
      if (voice.mechEnv > 1e-6) {
        const n = this.nextNoise();
        voice.mechLp += (n - voice.mechLp) * voice.mechCutoff;
        mechSample += voice.mechLp * voice.mechEnv;
        voice.mechEnv *= voice.mechDecay;
      }
      if (voice.attackBodyEnv > 1e-6) {
        const nb = this.nextNoise();
        voice.attackBodyLp += (nb - voice.attackBodyLp) * 0.032; // ~240 Hz wooden body impact
        mechSample += voice.attackBodyLp * voice.attackBodyEnv;
        voice.attackBodyEnv *= 0.996;
      }
      if (voice.attackClickEnv > 1e-6) {
        const nc = this.nextNoise();
        const hp = nc - voice.attackClickHpX1 + 0.72 * voice.attackClickHpY1;
        voice.attackClickHpX1 = nc;
        voice.attackClickHpY1 = hp;
        mechSample += hp * voice.attackClickEnv * 0.35;
        voice.attackClickEnv *= 0.985;
      }

      // 7. Pan voice bridge radiation + mechanical transients into stereo field
      const voiceMono = bridgeForce * 0.92 + mechSample;
      sumL += voiceMono * voice.panL;
      sumR += voiceMono * voice.panR;

      // 8. Auto-reclaim silent voices after attack settles
      if (
        !voice.hammerActive &&
        !voice.keyDown &&
        !voice.sustainHeld &&
        !voice.sostenutoHeld &&
        voice.energy < 1e-6 &&
        voice.age > 2400
      ) {
        voice.reset();
      } else if (!voice.hammerActive && voice.energy < 2e-7 && voice.age > 12000) {
        voice.reset();
      }
    }

    // Update Sympathetic Resonance Bus (bandlimited & soft-limited for unconditional stability)
    const sympHp = totalBridgeOut - this.sympHpX1 + 0.992 * this.sympHpY1;
    this.sympHpX1 = totalBridgeOut;
    this.sympHpY1 = sympHp;
    this.sympLpState += (sympHp - this.sympLpState) * 0.25;
    // Soft saturation prevents runaway resonance even with all 88 keys sustained
    this.sympBusState = Math.tanh(this.sympLpState);

    // Pedal mechanical sound
    if (this.pedalNoiseEnv > 1e-6) {
      const pn = this.nextNoise();
      this.pedalNoiseLp += (pn - this.pedalNoiseLp) * 0.04;
      const pSig = this.pedalNoiseLp * this.pedalNoiseEnv;
      sumL += pSig * 0.7;
      sumR += pSig * 0.7;
      this.pedalNoiseEnv *= 0.996;
    }

    // 9. Modal Spruce Soundboard Filtering (7 modes + acoustic radiation high-shelf)
    const sbRes = this.params.soundboardResonance;
    let boardL = 0;
    let boardR = 0;
    for (let m = 0; m < 7; m++) {
      boardL += this.boardModes[m].processL(sumL);
      boardR += this.boardModes[m].processR(sumR);
    }
    const bodyMix = 0.45 * sbRes;
    let sigL = sumL * 0.78 + boardL * bodyMix;
    let sigR = sumR * 0.78 + boardR * bodyMix;

    // Radiation efficiency tilt: gentle presence contour without harshness
    const rc = this.radCoeff;
    this.radLpL = (1 - rc) * sigL + rc * this.radLpL;
    this.radLpR = (1 - rc) * sigR + rc * this.radLpR;
    const presence = 0.38 * (0.4 + 0.6 * sbRes);
    sigL += (sigL - this.radLpL) * presence;
    sigR += (sigR - this.radLpR) * presence;

    // 10. Lid Position Filter (Closed -> warm muted, Open -> full transparent brilliance)
    const lc = this.lidCoeff;
    if (lc > 0.0001) {
      this.lidLpL = (1 - lc) * sigL + lc * this.lidLpL;
      this.lidLpR = (1 - lc) * sigR + lc * this.lidLpR;
      sigL = this.lidLpL;
      sigR = this.lidLpR;
    } else {
      this.lidLpL = sigL;
      this.lidLpR = sigR;
    }

    // 10.5 Stereo Soundboard Early Reflections (asymmetric L/R + allpass phase decorrelation)
    const erW = this.erWritePtr;
    this.erBufL[erW] = sigL;
    this.erBufR[erW] = sigR;
    const t1L = (erW - this.erTap1L) & this.erMask;
    const t2L = (erW - this.erTap2L) & this.erMask;
    const t1R = (erW - this.erTap1R) & this.erMask;
    const t2R = (erW - this.erTap2R) & this.erMask;
    const t3 = (erW - this.erTap3) & this.erMask;
    const erRawL = 0.52 * this.erBufR[t1L] - 0.45 * this.erBufR[t2L] + 0.30 * this.erBufL[t3];
    const erRawR0 = -0.52 * this.erBufL[t1R] + 0.45 * this.erBufL[t2R] - 0.30 * this.erBufR[t3];
    // 1st-order allpass phase decorrelator on right ER channel
    const apC = 0.55;
    const erRawR = apC * erRawR0 + this.erApX1 - apC * this.erApY1;
    this.erApX1 = erRawR0;
    this.erApY1 = erRawR;
    this.erLpL += (erRawL - this.erLpL) * 0.45;
    this.erLpR += (erRawR - this.erLpR) * 0.45;
    this.erWritePtr = (erW + 1) & this.erMask;
    const erMix = 0.36 + 0.30 * this.params.lidPosition;
    const dirL = sigL * 0.62;
    const dirR0 = sigR * 0.62;
    // Subtle 1st-order allpass on right direct path for realistic stereo microphone phase spread
    const spC = -0.45;
    const dirR = spC * dirR0 + this.stereoApX1 - spC * this.stereoApY1;
    this.stereoApX1 = dirR0;
    this.stereoApY1 = dirR;
    sigL = dirL + this.erLpL * erMix;
    sigR = dirR + this.erLpR * erMix;

    // 11. 8-Channel Householder FDN Concert Hall Reverb
    const revMix = this.params.reverbMix;
    if (revMix > 0.001) {
      // Feed stereo input into 8 FDN channels with slight stereo decorrelation
      const inL = sigL * 0.35;
      const inR = sigR * 0.35;
      let sumFdn = 0;
      const tapVals = [0, 0, 0, 0, 0, 0, 0, 0];

      for (let c = 0; c < 8; c++) {
        const rIdx = (this.fdnWritePtrs[c] - this.fdnDelays[c]) & this.fdnMask;
        const delayed = this.fdnBuffers[c][rIdx];
        // Light air absorption lowpass inside reverb loop for crystalline hall shimmer
        const damp = 0.10 + c * 0.014;
        const lp = (1 - damp) * delayed + damp * this.fdnLpStates[c];
        this.fdnLpStates[c] = lp;
        const decayed = lp * 0.82;
        tapVals[c] = decayed;
        sumFdn += decayed;
      }

      // Householder reflection matrix: y_i = x_i - (2/N) * sum(x)
      const houseFactor = sumFdn * 0.25; // 2/8 = 0.25
      let wetL = 0;
      let wetR = 0;

      for (let c = 0; c < 8; c++) {
        const inputMix = (c & 1) === 0 ? inL : inR;
        const nextVal = inputMix + (tapVals[c] - houseFactor);
        const wPtr = this.fdnWritePtrs[c];
        this.fdnBuffers[c][wPtr] = nextVal;
        this.fdnWritePtrs[c] = (wPtr + 1) & this.fdnMask;

        if ((c & 1) === 0) wetL += tapVals[c];
        else wetR += tapVals[c];
      }

      // Slight cross-bleed for realistic hall diffusion
      const revL = (wetL * 0.72 + wetR * 0.28) * 0.36;
      const revR = (wetR * 0.72 + wetL * 0.28) * 0.36;

      sigL = sigL * (1 - revMix * 0.35) + revL * revMix * 1.45;
      sigR = sigR * (1 - revMix * 0.35) + revR * revMix * 1.45;
    }

    // 12. Output DC Blocker + Master Gain + Gentle Analog Soft-Limiter
    const dcCoeff = 0.9994;
    const dcL = sigL - this.outDcX1L + dcCoeff * this.outDcY1L;
    this.outDcX1L = sigL;
    this.outDcY1L = dcL;

    const dcR = sigR - this.outDcX1R + dcCoeff * this.outDcY1R;
    this.outDcX1R = sigR;
    this.outDcY1R = dcR;

    const masterGain = this.params.masterVolume * 1.65;
    outPair[0] = Math.tanh(dcL * masterGain);
    outPair[1] = Math.tanh(dcR * masterGain);

    this.sampleCount++;
    this.bridgeEnergyAccum += Math.abs(totalBridgeOut);
  }

  /**
   * Collect compact telemetry snapshot for visualizers.
   */
  getTelemetry() {
    const activeVoices = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (!v.active) continue;
      activeVoices.push({
        midi: v.midi,
        energy: v.energy,
        displacement: v.lastDisplacement,
        hammerY: v.hammerY,
        hammerV: v.hammerV,
        hammerActive: v.hammerActive,
        hammerForce: v.lastHammerForce,
        damperAmount: v.damperAmount,
        keyDown: v.keyDown,
        sustainHeld: v.sustainHeld || v.sostenutoHeld,
        numStrings: v.numStrings,
        velocity: v.velocity,
      });
    }

    const events = this.recentHammerEvents.splice(0, this.recentHammerEvents.length);
    const bridgeEnergy = this.bridgeEnergyAccum / Math.max(1, 1500);
    this.bridgeEnergyAccum = 0;

    return {
      type: 'telemetry',
      activeVoices,
      bridgeEnergy,
      hammerEvents: events,
      pedals: {
        sustain: this.sustainPedal,
        sostenuto: this.sostenutoPedal,
        unaCorda: this.unaCordaPedal,
      },
    };
  }
}

// Register AudioWorkletProcessor only inside AudioWorkletGlobalScope
if (typeof AudioWorkletProcessor !== 'undefined') {
  class PianoPhysicsProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.engine = new PianoDSPEngine(sampleRate);
      this.outPair = new Float32Array(2);
      this.telemetryCounter = 0;

      // Recording ring accumulation
      this.isRecording = false;
      this.recBufferSize = 4096;
      this.recL = new Float32Array(this.recBufferSize);
      this.recR = new Float32Array(this.recBufferSize);
      this.recPtr = 0;

      this.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        switch (msg.type) {
          case 'noteOn':
            this.engine.noteOn(msg.midi, msg.velocity);
            break;
          case 'noteOff':
            this.engine.noteOff(msg.midi);
            break;
          case 'pedal':
            this.engine.setPedal(msg.pedal, msg.value);
            break;
          case 'params':
            this.engine.updateParams(msg.params);
            break;
          case 'panic':
            this.engine.panic();
            break;
          case 'recording':
            this.setRecording(msg.enabled);
            break;
        }
      };
    }

    setRecording(enabled) {
      if (this.isRecording && !enabled && this.recPtr > 0) {
        this.flushRecording();
      }
      this.isRecording = !!enabled;
      if (this.isRecording) {
        this.recPtr = 0;
      }
    }

    flushRecording() {
      const len = this.recPtr;
      if (len <= 0) return;
      const chunkL = this.recL.slice(0, len);
      const chunkR = this.recR.slice(0, len);
      this.recPtr = 0;
      this.port.postMessage(
        {
          type: 'recordChunk',
          left: chunkL,
          right: chunkR,
          sampleRate,
        },
        [chunkL.buffer, chunkR.buffer]
      );
    }

    process(_inputs, outputs) {
      const output = outputs[0];
      if (!output || output.length === 0) return true;
      const outL = output[0];
      const outR = output[1] || output[0];
      const frames = outL.length;

      for (let i = 0; i < frames; i++) {
        this.engine.processSample(this.outPair);
        const sL = this.outPair[0];
        const sR = this.outPair[1];
        outL[i] = sL;
        if (output.length > 1) {
          outR[i] = sR;
        }

        if (this.isRecording) {
          this.recL[this.recPtr] = sL;
          this.recR[this.recPtr] = sR;
          this.recPtr++;
          if (this.recPtr >= this.recBufferSize) {
            this.flushRecording();
          }
        }
      }

      // Send physics telemetry at ~30Hz (every ~12 blocks @ 48kHz)
      this.telemetryCounter++;
      if (this.telemetryCounter >= 12) {
        this.telemetryCounter = 0;
        this.port.postMessage(this.engine.getTelemetry());
      }

      return true;
    }
  }

  registerProcessor('piano-physics-processor', PianoPhysicsProcessor);
}
