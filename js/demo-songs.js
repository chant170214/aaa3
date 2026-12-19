/**
 * Built-in Musical Performances & Acoustic Physics Demonstrations
 * Designed to showcase nonlinear hammer voicing, sympathetic string resonance,
 * two-stage unison decay, and 88-key inharmonicity scaling.
 */

export const DEMO_SONGS = {
  nocturne: {
    id: 'nocturne',
    title: 'Romantic Nocturne in E♭',
    description: 'Rich sustain resonance, singing cantabile treble & two-stage decay',
    events: [
      // Bar 1 - Eb major arpeggio + expressive melody
      { t: 0.0, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 0.05, midi: 39, vel: 0.56, dur: 2.2 }, // Eb2
      { t: 0.35, midi: 46, vel: 0.45, dur: 1.8 }, // Bb2
      { t: 0.65, midi: 55, vel: 0.48, dur: 1.5 }, // G3
      { t: 0.65, midi: 70, vel: 0.72, dur: 1.4 }, // Bb4 (melody)
      { t: 0.95, midi: 58, vel: 0.42, dur: 1.2 }, // Bb3
      { t: 1.25, midi: 63, vel: 0.44, dur: 0.9 }, // Eb4
      { t: 1.55, midi: 67, vel: 0.48, dur: 0.7 }, // G4
      { t: 1.85, midi: 79, vel: 0.80, dur: 1.6 }, // G5 (expressive leap)
      { t: 2.35, midi: 77, vel: 0.64, dur: 0.5 }, // F5
      { t: 2.75, midi: 79, vel: 0.68, dur: 0.4 }, // G5
      { t: 3.10, midi: 77, vel: 0.62, dur: 0.5 }, // F5
      { t: 3.50, midi: 75, vel: 0.70, dur: 1.4 }, // Eb5

      // Bar 2 - Bb7 harmony
      { t: 3.55, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 3.65, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 3.70, midi: 34, vel: 0.58, dur: 2.5 }, // Bb1
      { t: 4.00, midi: 46, vel: 0.44, dur: 2.0 }, // Bb2
      { t: 4.30, midi: 56, vel: 0.46, dur: 1.6 }, // Ab3
      { t: 4.60, midi: 62, vel: 0.46, dur: 1.3 }, // D4
      { t: 4.60, midi: 74, vel: 0.74, dur: 1.2 }, // D5
      { t: 4.95, midi: 65, vel: 0.45, dur: 1.0 }, // F4
      { t: 5.30, midi: 72, vel: 0.66, dur: 0.6 }, // C5
      { t: 5.75, midi: 70, vel: 0.62, dur: 0.7 }, // Bb4

      // Bar 3 - Warm resolution to Eb major
      { t: 6.30, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 6.40, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 6.45, midi: 27, vel: 0.62, dur: 3.2 }, // Eb1 deep bass
      { t: 6.45, midi: 39, vel: 0.52, dur: 3.2 }, // Eb2
      { t: 6.75, midi: 51, vel: 0.46, dur: 2.8 }, // Eb3
      { t: 7.05, midi: 58, vel: 0.44, dur: 2.5 }, // Bb3
      { t: 7.35, midi: 67, vel: 0.56, dur: 2.2 }, // G4
      { t: 7.35, midi: 75, vel: 0.76, dur: 2.4 }, // Eb5
      { t: 7.75, midi: 70, vel: 0.42, dur: 1.8 }, // Bb4
      { t: 8.20, midi: 79, vel: 0.68, dur: 2.0 }, // G5
      { t: 8.70, midi: 87, vel: 0.58, dur: 2.2 }, // Eb6
      { t: 10.6, type: 'pedal', pedal: 'sustain', val: 0 },
    ],
  },

  impressionist: {
    id: 'impressionist',
    title: 'Clair de Resonance (D♭)',
    description: 'Delicate pp felt touch, open damper harp & cascading upper partials',
    events: [
      { t: 0.0, type: 'pedal', pedal: 'unaCorda', val: 1 },
      { t: 0.0, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 0.05, midi: 37, vel: 0.40, dur: 3.0 }, // Db2
      { t: 0.25, midi: 49, vel: 0.36, dur: 2.8 }, // Db3
      { t: 0.45, midi: 56, vel: 0.35, dur: 2.6 }, // Ab3
      { t: 0.70, midi: 65, vel: 0.48, dur: 2.2 }, // F4
      { t: 0.70, midi: 77, vel: 0.52, dur: 2.2 }, // F5
      { t: 1.35, midi: 73, vel: 0.46, dur: 1.4 }, // Db5
      { t: 1.90, midi: 75, vel: 0.49, dur: 0.9 }, // Eb5
      { t: 2.45, midi: 73, vel: 0.44, dur: 1.2 }, // Db5

      // Descending shimmer
      { t: 2.95, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 3.05, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 3.10, midi: 44, vel: 0.42, dur: 2.8 }, // Ab2
      { t: 3.30, midi: 56, vel: 0.36, dur: 2.6 }, // Ab3
      { t: 3.55, midi: 63, vel: 0.38, dur: 2.3 }, // Eb4
      { t: 3.80, midi: 72, vel: 0.50, dur: 2.0 }, // C5
      { t: 4.15, midi: 80, vel: 0.45, dur: 1.6 }, // Ab5
      { t: 4.45, midi: 77, vel: 0.42, dur: 1.4 }, // F5
      { t: 4.75, midi: 73, vel: 0.40, dur: 1.2 }, // Db5
      { t: 5.05, midi: 72, vel: 0.38, dur: 1.1 }, // C5
      { t: 5.35, midi: 68, vel: 0.36, dur: 1.2 }, // Ab4

      // Open bright pedal bloom
      { t: 5.90, type: 'pedal', pedal: 'unaCorda', val: 0 },
      { t: 5.95, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 6.05, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 6.10, midi: 37, vel: 0.58, dur: 3.6 },
      { t: 6.22, midi: 49, vel: 0.50, dur: 3.4 },
      { t: 6.34, midi: 56, vel: 0.48, dur: 3.2 },
      { t: 6.46, midi: 61, vel: 0.46, dur: 3.0 },
      { t: 6.58, midi: 65, vel: 0.48, dur: 2.8 },
      { t: 6.72, midi: 68, vel: 0.50, dur: 2.6 },
      { t: 6.86, midi: 73, vel: 0.54, dur: 2.5 },
      { t: 7.02, midi: 77, vel: 0.56, dur: 2.4 },
      { t: 7.18, midi: 85, vel: 0.52, dur: 2.6 },
      { t: 9.60, type: 'pedal', pedal: 'sustain', val: 0 },
    ],
  },

  dynamics: {
    id: 'dynamics',
    title: 'Hammer Nonlinearity (pp → ff)',
    description: 'Progressive velocity strikes showing felt compression & upper partial bloom',
    events: [
      { t: 0.0, type: 'pedal', pedal: 'sustain', val: 0 },
      // Single A3 note from ppp to fff
      { t: 0.1, midi: 57, vel: 0.18, dur: 0.9 },
      { t: 1.1, midi: 57, vel: 0.38, dur: 0.9 },
      { t: 2.1, midi: 57, vel: 0.58, dur: 0.9 },
      { t: 3.1, midi: 57, vel: 0.78, dur: 0.9 },
      { t: 4.1, midi: 57, vel: 0.96, dur: 1.3 },

      // Rich C minor / major chords pp -> ff
      { t: 5.7, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 5.8, midi: 36, vel: 0.28, dur: 1.5 },
      { t: 5.8, midi: 48, vel: 0.28, dur: 1.5 },
      { t: 5.8, midi: 55, vel: 0.28, dur: 1.5 },
      { t: 5.8, midi: 64, vel: 0.28, dur: 1.5 },

      { t: 7.4, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 7.5, type: 'pedal', pedal: 'sustain', val: 1 },
      { t: 7.55, midi: 36, vel: 0.92, dur: 2.8 },
      { t: 7.55, midi: 48, vel: 0.88, dur: 2.8 },
      { t: 7.55, midi: 55, vel: 0.88, dur: 2.8 },
      { t: 7.55, midi: 64, vel: 0.92, dur: 2.8 },
      { t: 7.55, midi: 72, vel: 0.94, dur: 2.8 },
      { t: 10.4, type: 'pedal', pedal: 'sustain', val: 0 },
    ],
  },

  sympatheticSweep: {
    id: 'sympatheticSweep',
    title: 'Sympathetic Resonance & 88-Key Test',
    description: 'Silent key-hold overtone excitation followed by full A0–C8 physical sweep',
    events: [
      // Phase 1: Silently depress C4, G4, E5 (vel=0.02 lifts dampers without hammer sound)
      { t: 0.0, type: 'pedal', pedal: 'sustain', val: 0 },
      { t: 0.1, midi: 60, vel: 0.02, dur: 4.4 },
      { t: 0.12, midi: 67, vel: 0.02, dur: 4.4 },
      { t: 0.14, midi: 76, vel: 0.02, dur: 4.4 },
      // Strike low C2 staccato forte -> C4, G4, E5 ring out purely via bridge resonance!
      { t: 0.5, midi: 36, vel: 0.96, dur: 0.45 },
      { t: 1.6, midi: 36, vel: 0.96, dur: 0.45 },

      // Phase 2: White-key sweep across bass wound to damperless treble
      { t: 4.7, type: 'pedal', pedal: 'sustain', val: 1 },
      ...buildScaleSweep(4.8, 0.095),
      { t: 10.5, type: 'pedal', pedal: 'sustain', val: 0 },
    ],
  },
};

function buildScaleSweep(startTime, stepSec) {
  const whiteOffsets = [0, 2, 4, 5, 7, 9, 11];
  const evs = [];
  let t = startTime;
  for (let midi = 21; midi <= 108; midi++) {
    const pc = midi % 12;
    if (whiteOffsets.includes(pc)) {
      const norm = (midi - 21) / 87;
      evs.push({
        t,
        midi,
        vel: 0.55 + 0.3 * Math.sin(norm * Math.PI),
        dur: 0.45,
      });
      t += stepSec;
    }
  }
  return evs;
}

export class DemoPlayer {
  constructor(audioEngine, keyboardUI) {
    this.audio = audioEngine;
    this.keyboardUI = keyboardUI;
    this.playing = false;
    this.timers = [];
    this.onStateChange = null;
  }

  play(songId) {
    this.stop();
    const song = DEMO_SONGS[songId];
    if (!song) return;

    this.playing = true;
    if (this.onStateChange) this.onStateChange(true, songId);

    let maxT = 0;
    for (const ev of song.events) {
      if (ev.t > maxT) maxT = ev.t;
      const startMs = ev.t * 1000;

      if (ev.type === 'pedal') {
        const tid = window.setTimeout(() => {
          if (!this.playing) return;
          this.audio.setPedal(ev.pedal, ev.val);
          this.keyboardUI.setPedalVisual(ev.pedal, ev.val);
        }, startMs);
        this.timers.push(tid);
      } else {
        const tidOn = window.setTimeout(() => {
          if (!this.playing) return;
          this.keyboardUI.triggerNoteOn(ev.midi, ev.vel);
        }, startMs);
        this.timers.push(tidOn);

        const endMs = (ev.t + ev.dur) * 1000;
        if (endMs / 1000 > maxT) maxT = endMs / 1000;
        const tidOff = window.setTimeout(() => {
          if (!this.playing) return;
          this.keyboardUI.triggerNoteOff(ev.midi);
        }, endMs);
        this.timers.push(tidOff);
      }
    }

    const endTid = window.setTimeout(() => {
      this.stop(false);
    }, (maxT + 0.6) * 1000);
    this.timers.push(endTid);
  }

  stop(silence = true) {
    for (const tid of this.timers) {
      clearTimeout(tid);
    }
    this.timers = [];
    const wasPlaying = this.playing;
    this.playing = false;

    if (silence && wasPlaying) {
      this.audio.setPedal('sustain', 0);
      this.audio.setPedal('unaCorda', 0);
      this.audio.setPedal('sostenuto', 0);
      this.keyboardUI.setPedalVisual('sustain', 0);
      this.keyboardUI.setPedalVisual('unaCorda', 0);
      this.keyboardUI.setPedalVisual('sostenuto', 0);
      for (let m = 21; m <= 108; m++) {
        this.keyboardUI.triggerNoteOff(m);
      }
    }

    if (this.onStateChange) this.onStateChange(false, null);
  }
}
