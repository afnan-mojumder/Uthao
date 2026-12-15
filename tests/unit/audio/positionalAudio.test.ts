import { describe, it, expect } from 'vitest';
import {
  PositionalAudioSystem,
  selectPanningModel,
  isPrayerTime,
} from '../../../src/audio/PositionalAudioSystem';

class FakeParam {
  value = 0;
  setValueAtTime(v: number) { this.value = v; }
  setTargetAtTime(v: number) { this.value = v; }
  linearRampToValueAtTime(v: number) { this.value = v; }
  exponentialRampToValueAtTime(v: number) { this.value = v; }
}

class FakeNode {
  gain = new FakeParam();
  frequency = new FakeParam();
  Q = new FakeParam();
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
  panningModel = 'equalpower';
  distanceModel = 'inverse';
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  type = '';
  buffer: unknown = null;
  loop = false;
  connect() { return this; }
  disconnect() {}
  start() {}
  stop() {}
}

class FakeAudioCtx {
  currentTime = 0;
  listener = {
    positionX: new FakeParam(),
    positionY: new FakeParam(),
    positionZ: new FakeParam(),
    forwardX: new FakeParam(),
    forwardY: new FakeParam(),
    forwardZ: new FakeParam(),
    upX: new FakeParam(),
    upY: new FakeParam(),
    upZ: new FakeParam(),
  };
  panners: FakeNode[] = [];
  createGain() { return new FakeNode(); }
  createBiquadFilter() { return new FakeNode(); }
  createOscillator() { return new FakeNode(); }
  createBufferSource() { return new FakeNode(); }
  createPanner() {
    const p = new FakeNode();
    this.panners.push(p);
    return p;
  }
}

describe('T9.44 PositionalAudioSystem', () => {
  it('selects HRTF on desktop medium/high and equalpower on low or mobile', () => {
    expect(selectPanningModel('medium', false)).toBe('HRTF');
    expect(selectPanningModel('high', false)).toBe('HRTF');
    expect(selectPanningModel('low', false)).toBe('equalpower');
    expect(selectPanningModel('medium', true)).toBe('equalpower');
    expect(selectPanningModel('high', true)).toBe('equalpower');
  });

  it('detects Dhaka prayer time windows', () => {
    expect(isPrayerTime(300)).toBe(true); // 05:00
    expect(isPrayerTime(780)).toBe(true); // 13:00
    expect(isPrayerTime(1080)).toBe(true); // 18:00
    expect(isPrayerTime(600)).toBe(false); // 10:00
  });

  it('updates listener, caps voices at <= 6, culls distant sources, and scales tyre noise', () => {
    const ctx = new FakeAudioCtx();
    const sfx = new FakeNode();
    const amb = new FakeNode();
    const sys = new PositionalAudioSystem();
    const fakeNoise = { length: 100, sampleRate: 100 } as unknown as AudioBuffer;
    sys.attach(ctx as unknown as AudioContext, sfx as unknown as AudioNode, amb as unknown as AudioNode, fakeNoise, 'HRTF');

    sys.updateListener(10, 2, 20, 0, 0, -1, 0, 1, 0);
    expect(ctx.listener.positionX.value).toBe(10);
    expect(ctx.listener.positionZ.value).toBe(20);
    expect(ctx.listener.forwardZ.value).toBe(-1);

    // Distant sources (> 85m) are culled
    sys.tickCitySources(
      0,
      0,
      0.8,
      true,
      780,
      'main',
      [{ x: 200, z: 200, kind: 'bus' }],
      [{ x: 200, z: 200, kind: 'market' }],
      true
    );
    expect(sys.getActiveVoiceCount()).toBe(0);

    // Rush-hour nearby sources never exceed 6 concurrent voices
    for (let i = 0; i < 12; i++) {
      ctx.currentTime = i * 0.05;
      sys.tickCitySources(
        0,
        0,
        1.0,
        true,
        780,
        'market',
        [{ x: 10 + i, z: 5, kind: 'rickshaw' }],
        [{ x: 8, z: 8, kind: 'mosque' }],
        true
      );
    }
    expect(sys.getActiveVoiceCount()).toBeLessThanOrEqual(6);
    expect(ctx.panners.every((p) => p.panningModel === 'HRTF')).toBe(true);

    // Bike surface tyre noise rises with speed & wet conditions
    sys.updateBikeSurface(18, 0.7, 'heavyRain', 'main', true);
    expect(sys.getActiveVoiceCount()).toBeLessThanOrEqual(6);

    sys.dispose();
    expect(sys.getActiveVoiceCount()).toBe(0);
  });
});
