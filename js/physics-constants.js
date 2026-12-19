/**
 * Physical constants, 88-key acoustic scaling, Railsback tuning,
 * inharmonicity coefficients, and acoustic presets for physical modeling piano.
 *
 * Pure ES module compatible with both Window and AudioWorkletGlobalScope.
 */

export const MIDI_MIN = 21; // A0
export const MIDI_MAX = 108; // C8
export const NUM_KEYS = 88;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * Convert MIDI note number (21..108) to display name (e.g. "A0", "C4").
 * @param {number} midi
 * @returns {string}
 */
export function midiToNoteName(midi) {
  const pitchClass = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[pitchClass]}${octave}`;
}

/**
 * Check if a MIDI note corresponds to a black key.
 * @param {number} midi
 * @returns {boolean}
 */
export function isBlackKey(midi) {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

/**
 * Compute Railsback stretch tuning offset in cents for a given MIDI note.
 * Empirical approximation of a 9-foot concert grand:
 * - Bass notes slightly flat (~ -26 cents at A0)
 * - Midrange around A4 near 0 cents
 * - Treble stretches sharp (~ +30 cents at C8)
 *
 * @param {number} midiNote
 * @param {number} stretchAmount
 * @returns {number} offset in cents
 */
export function computeRailsbackCents(midiNote, stretchAmount = 1.0) {
  if (midiNote < 69) {
    const norm = (69 - midiNote) / 48; // 0 at A4, 1 at A0
    return -26.0 * Math.pow(norm, 1.85) * stretchAmount;
  }
  const norm = (midiNote - 69) / 39; // 0 at A4, 1 at C8
  return 30.0 * Math.pow(norm, 1.9) * stretchAmount;
}

/**
 * Compute physical parameters for any of the 88 piano keys.
 *
 * @param {number} midiNote 21..108
 * @param {number} stretchAmount 0.0..1.5 (1.0 = standard concert stretch)
 * @returns {object}
 */
export function computeKeyPhysics(midiNote, stretchAmount = 1.0) {
  const clampedMidi = Math.max(MIDI_MIN, Math.min(MIDI_MAX, midiNote));
  const norm = (clampedMidi - MIDI_MIN) / (MIDI_MAX - MIDI_MIN); // 0..1

  // 1. Fundamental frequency with Railsback stretch tuning
  const equalTempFreq = 440.0 * Math.pow(2, (clampedMidi - 69) / 12);
  const stretchCents = computeRailsbackCents(clampedMidi, stretchAmount);
  const f0 = equalTempFreq * Math.pow(2, stretchCents / 1200);

  // 2. String inharmonicity coefficient B (fitted to acoustic grand reference)
  // C5 (MIDI 72) ~ 0.00036, G5 (MIDI 79) ~ 0.00062, C8 (MIDI 108) ~ 0.0095
  const bassWoundTerm = 0.00014 * Math.exp(-0.18 * (clampedMidi - MIDI_MIN));
  const trebleStiffnessTerm = 0.000016 * Math.exp(0.0615 * (clampedMidi - MIDI_MIN));
  const inharmonicityB = bassWoundTerm + trebleStiffnessTerm;

  // 3. Unison string count (concert grand stringing scale)
  // A0..G1 (21..31): 1 copper-wound bass string
  // G#1..F2 (32..41): 2 copper-wound strings
  // F#2..C8 (42..108): 3 plain steel strings
  let numStrings = 3;
  if (clampedMidi <= 31) {
    numStrings = 1;
  } else if (clampedMidi <= 41) {
    numStrings = 2;
  }

  // 4. Unison detuning in cents (creates 2-3 Hz natural beating & two-stage decay)
  let detuneCents;
  if (numStrings === 1) {
    detuneCents = [0.0];
  } else if (numStrings === 2) {
    const spread = 0.75 + 0.35 * norm;
    detuneCents = [-spread, spread * 0.95];
  } else {
    // Slightly asymmetric 3-string spread for realistic bridge coupling beat patterns
    const spread = 0.95 + 0.85 * norm;
    detuneCents = [-spread, 0.08 * spread, spread * 1.15];
  }

  // 5. Hammer physical properties (normalized model parameters tuned for 48kHz sub-stepped solver)
  // Mass decreases from bass (~1.55) to treble (~0.52)
  const hammerMass = 1.55 - 1.03 * Math.pow(norm, 0.78);

  // Felt stiffness increases substantially from bass to treble
  const hammerStiffness = 2.4 * Math.pow(1 + 14.0 * Math.pow(norm, 1.3), 1.0);

  // Nonlinear compression exponent p (2.25 in bass -> 2.90 in treble)
  const hammerExponent = 2.25 + 0.65 * norm;

  // Hysteresis damping factor inside felt compression
  const hammerHysteresis = 0.14 - 0.04 * norm;

  // Strike ratio along string length (from nut/agraffe to hammer): ~1/7.6 in bass -> ~1/12.5 in high treble
  const strikeRatio = 1.0 / (7.6 + 4.9 * Math.pow(norm, 1.25));

  // 6. String characteristic impedance (bass wound strings are thicker/heavier -> higher Z)
  const stringImpedance = 1.8 - 1.05 * Math.pow(norm, 0.65);

  // 7. Damper presence: keys >= F#6 (MIDI 90) have no dampers on a real grand piano
  const hasDamper = clampedMidi < 90;

  // 8. Frequency-dependent loss & base decay factor derived from physical T60
  // Internal string T60 ranges from ~34s (A0) down to ~2.4s (C8), while bridge coupling provides the faster prompt decay
  const internalT60 = 34.0 * Math.exp(-2.65 * Math.pow(norm, 1.15));
  const decayBase = Math.min(0.99997, Math.pow(10, -3.0 / (f0 * internalT60)));

  // High-frequency 1-pole loop loss: crystal attack high frequencies decay cleanly at ~18-24 dB/s leaving pure singing sustain
  const omegaApprox = (2 * Math.PI * f0) / 48000;
  const maxSafeLoss =
    (1 - Math.pow(10, -0.06 / f0)) / Math.max(1e-6, 1 - Math.cos(omegaApprox));
  const rawLoss = 0.014 + 0.022 * Math.pow(norm, 1.05);
  const lossCoeff = Math.max(0.00012, Math.min(rawLoss, maxSafeLoss, 0.055));

  // 9. Stereo field positioning from bass (left) to treble (right)
  const pan = -0.62 + 1.24 * norm;

  return {
    midi: clampedMidi,
    name: midiToNoteName(clampedMidi),
    norm,
    f0,
    equalTempFreq,
    stretchCents,
    inharmonicityB,
    numStrings,
    detuneCents,
    hammerMass,
    hammerStiffness,
    hammerExponent,
    hammerHysteresis,
    strikeRatio,
    stringImpedance,
    hasDamper,
    decayBase,
    lossCoeff,
    pan,
  };
}

/**
 * Default physical parameter settings (user-controllable sliders).
 */
export const DEFAULT_PARAMS = {
  hammerHardness: 1.0, // 0.35 (soft felt) .. 1.8 (hard voiced)
  stiffnessScale: 1.0, // 0.1 (ideal string) .. 2.2 (high inharmonicity)
  unisonDetune: 1.0, // 0.0 (pure) .. 2.5 (honky-tonk)
  sympatheticResonance: 1.0, // 0.0 .. 1.8
  lidPosition: 0.95, // 0.0 (closed) .. 1.0 (full concert stick)
  stretchTuning: 1.0, // 0.0 (equal temp) .. 1.4 (wide concert stretch)
  reverbMix: 0.22, // 0.0 (dry) .. 0.75 (cathedral hall)
  mechanicalNoise: 0.45, // 0.0 .. 1.5
  soundboardResonance: 0.95, // 0.3 .. 1.5
  masterVolume: 0.82,
};

/**
 * Curated acoustic & historical presets.
 */
export const PRESETS = {
  concertGrand: {
    id: 'concertGrand',
    name: 'Concert Grand D',
    subtitle: 'Calibrated to 5-note acoustic grand piano reference (crystal attack & two-stage decay)',
    params: {
      hammerHardness: 1.0,
      stiffnessScale: 1.0,
      unisonDetune: 1.0,
      sympatheticResonance: 1.05,
      lidPosition: 0.95,
      stretchTuning: 1.0,
      reverbMix: 0.22,
      mechanicalNoise: 0.45,
      soundboardResonance: 0.95,
    },
  },
  studioBright: {
    id: 'studioBright',
    name: 'Bright Studio Grand',
    subtitle: 'Hard-lacquered hammers, crisp attack & close studio mics',
    params: {
      hammerHardness: 1.42,
      stiffnessScale: 1.12,
      unisonDetune: 0.85,
      sympatheticResonance: 0.9,
      lidPosition: 1.0,
      stretchTuning: 1.05,
      reverbMix: 0.15,
      mechanicalNoise: 0.5,
      soundboardResonance: 1.1,
    },
  },
  feltIntimate: {
    id: 'feltIntimate',
    name: 'Intimate Felt Piano',
    subtitle: 'Muted practice felt, warm low-pass hammers & close action noise',
    params: {
      hammerHardness: 0.42,
      stiffnessScale: 0.78,
      unisonDetune: 1.15,
      sympatheticResonance: 0.8,
      lidPosition: 0.28,
      stretchTuning: 0.9,
      reverbMix: 0.22,
      mechanicalNoise: 1.25,
      soundboardResonance: 0.85,
    },
  },
  fortepiano: {
    id: 'fortepiano',
    name: 'Historical Fortepiano',
    subtitle: 'Light leather hammers, thinner strings & rapid clear decay',
    params: {
      hammerHardness: 1.24,
      stiffnessScale: 0.45,
      unisonDetune: 1.2,
      sympatheticResonance: 0.65,
      lidPosition: 0.72,
      stretchTuning: 0.35,
      reverbMix: 0.24,
      mechanicalNoise: 0.95,
      soundboardResonance: 0.78,
    },
  },
  experimentalMetallic: {
    id: 'experimentalMetallic',
    name: 'Prepared / High-Stiffness',
    subtitle: 'Extreme dispersion & metallic chime-like overtone stretching',
    params: {
      hammerHardness: 1.65,
      stiffnessScale: 2.1,
      unisonDetune: 1.85,
      sympatheticResonance: 1.55,
      lidPosition: 1.0,
      stretchTuning: 1.25,
      reverbMix: 0.46,
      mechanicalNoise: 0.8,
      soundboardResonance: 1.25,
    },
  },
};
