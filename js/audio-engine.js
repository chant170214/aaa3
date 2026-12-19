/**
 * Web Audio API Manager, AudioWorklet Bridge, Web MIDI Controller, and WAV Recorder.
 */

import { DEFAULT_PARAMS } from './physics-constants.js';

export class PianoAudioEngine {
  constructor() {
    this.ctx = null;
    this.workletNode = null;
    this.analyser = null;
    this.initialized = false;
    this.initializing = null;

    this.params = { ...DEFAULT_PARAMS };
    this.pedals = { sustain: 0, sostenuto: 0, unaCorda: 0 };

    // Callbacks
    this.onTelemetry = null;
    this.onMidiStatus = null;
    this.onMidiNote = null;
    this.onMidiPedal = null;

    // Recording buffers
    this.isRecording = false;
    this.recChunksL = [];
    this.recChunksR = [];
    this.recSampleRate = 48000;
    this.recTotalSamples = 0;

    // Web MIDI
    this.midiAccess = null;
    this.midiInputs = [];
  }

  async init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }
    if (this.initializing) {
      return this.initializing;
    }

    this.initializing = (async () => {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      await this.ctx.audioWorklet.addModule('./js/piano-worklet.js');

      this.workletNode = new AudioWorkletNode(this.ctx, 'piano-physics-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 4096;
      this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.minDecibels = -105;
      this.analyser.maxDecibels = -5;

      this.workletNode.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.workletNode.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'telemetry') {
          if (this.onTelemetry) this.onTelemetry(msg);
        } else if (msg.type === 'recordChunk') {
          this.recSampleRate = msg.sampleRate || this.ctx.sampleRate;
          this.recChunksL.push(msg.left);
          this.recChunksR.push(msg.right);
          this.recTotalSamples += msg.left.length;
        }
      };

      // Sync initial parameters
      this.workletNode.port.postMessage({ type: 'params', params: this.params });
      this.initialized = true;
    })();

    return this.initializing;
  }

  getSampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  noteOn(midi, velocity = 0.75) {
    if (!this.initialized || !this.workletNode) return;
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    this.workletNode.port.postMessage({ type: 'noteOn', midi, velocity });
  }

  noteOff(midi) {
    if (!this.initialized || !this.workletNode) return;
    this.workletNode.port.postMessage({ type: 'noteOff', midi });
  }

  setPedal(pedal, value) {
    this.pedals[pedal] = value;
    if (!this.initialized || !this.workletNode) return;
    this.workletNode.port.postMessage({ type: 'pedal', pedal, value });
  }

  updateParams(partialParams) {
    Object.assign(this.params, partialParams);
    if (!this.initialized || !this.workletNode) return;
    this.workletNode.port.postMessage({ type: 'params', params: partialParams });
  }

  panic() {
    if (!this.initialized || !this.workletNode) return;
    this.workletNode.port.postMessage({ type: 'panic' });
  }

  // --- WAV Recording ---

  startRecording() {
    if (!this.initialized || !this.workletNode) return false;
    this.recChunksL = [];
    this.recChunksR = [];
    this.recTotalSamples = 0;
    this.isRecording = true;
    this.workletNode.port.postMessage({ type: 'recording', enabled: true });
    return true;
  }

  stopRecordingAndBuildWav() {
    if (!this.initialized || !this.workletNode || !this.isRecording) return null;
    this.isRecording = false;
    this.workletNode.port.postMessage({ type: 'recording', enabled: false });

    // Wait slightly? Callers can give 60ms for final flush, or encode available chunks
    return this.encodeWavFromChunks();
  }

  encodeWavFromChunks() {
    const total = this.recTotalSamples;
    if (total === 0) return null;

    const numChannels = 2;
    const sampleRate = this.recSampleRate;
    const bytesPerSample = 2;
    const dataByteLength = total * numChannels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // Linear PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataByteLength, true);

    let offset = 44;
    for (let c = 0; c < this.recChunksL.length; c++) {
      const chL = this.recChunksL[c];
      const chR = this.recChunksR[c];
      const len = chL.length;
      for (let i = 0; i < len; i++) {
        const sL = Math.max(-1, Math.min(1, chL[i]));
        const sR = Math.max(-1, Math.min(1, chR[i]));
        view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
        view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
        offset += 4;
      }
    }

    return new Blob([buffer], { type: 'audio/wav' });
  }

  // --- Web MIDI API ---

  async connectMIDI() {
    if (!navigator.requestMIDIAccess) {
      if (this.onMidiStatus) {
        this.onMidiStatus({ supported: false, devices: [] });
      }
      return false;
    }

    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this.bindMidiInputs();
      this.midiAccess.onstatechange = () => this.bindMidiInputs();
      return true;
    } catch {
      if (this.onMidiStatus) {
        this.onMidiStatus({ supported: true, error: true, devices: [] });
      }
      return false;
    }
  }

  bindMidiInputs() {
    if (!this.midiAccess) return;
    const devices = [];
    this.midiAccess.inputs.forEach((input) => {
      devices.push(input.name || 'MIDI Device');
      input.onmidimessage = (e) => this.handleMidiMessage(e);
    });
    this.midiInputs = devices;
    if (this.onMidiStatus) {
      this.onMidiStatus({ supported: true, devices });
    }
  }

  handleMidiMessage(event) {
    const data = event.data;
    if (!data || data.length < 2) return;
    const status = data[0] & 0xf0;
    const d1 = data[1];
    const d2 = data.length > 2 ? data[2] : 0;

    if (status === 0x90 && d2 > 0) {
      const vel = d2 / 127;
      this.noteOn(d1, vel);
      if (this.onMidiNote) this.onMidiNote(d1, true, vel);
    } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
      this.noteOff(d1);
      if (this.onMidiNote) this.onMidiNote(d1, false, 0);
    } else if (status === 0xb0) {
      // Control Change: Sustain (64), Sostenuto (66), Una Corda (67)
      const val = d2 / 127;
      if (d1 === 64) {
        this.setPedal('sustain', val);
        if (this.onMidiPedal) this.onMidiPedal('sustain', val);
      } else if (d1 === 66) {
        this.setPedal('sostenuto', val);
        if (this.onMidiPedal) this.onMidiPedal('sostenuto', val);
      } else if (d1 === 67) {
        this.setPedal('unaCorda', val);
        if (this.onMidiPedal) this.onMidiPedal('unaCorda', val);
      }
    }
  }
}
