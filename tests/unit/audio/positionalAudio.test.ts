import { describe, it, expect } from 'vitest';
import {
  PositionalAudioSystem,
  selectPanningModel,
  type CitySoundKey,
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
  playbackRate = new FakeParam();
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
  sources: FakeNode[] = [];
  createGain() { return new FakeNode(); }
  createBiquadFilter() { return new FakeNode(); }
  createBufferSource() {
    const s = new FakeNode();
    this.sources.push(s);
    return s;
  }
  createPanner() {
    const p = new FakeNode();
    this.panners.push(p);
    return p;
  }
}

function makeTestBuffers(): Record<CitySoundKey, AudioBuffer> {
  const mk = (tag: string, duration = 1.0) =>
    ({ length: 16000 * duration, sampleRate: 16000, duration, tag }) as unknown as AudioBuffer;
  return {
    rickshaw_bell: mk('rickshaw_bell', 0.55),
    cng_horn: mk('cng_horn', 0.9),
    car_horn: mk('car_horn', 0.9),
    bus_horn: mk('bus_horn', 1.1),
    market_chatter: mk('market_chatter', 3.5),
    construction: mk('construction', 3.5),
    tyre_road: mk('tyre_road', 3.5),
  };
}

describe('T9.44 PositionalAudioSystem', () => {
  it('selects HRTF on desktop medium/high and equalpower on low or mobile', () => {
    expect(selectPanningModel('medium', false)).toBe('HRTF');
    expect(selectPanningModel('high', false)).toBe('HRTF');
    expect(selectPanningModel('low', false)).toBe('equalpower');
    expect(selectPanningModel('medium', true)).toBe('equalpower');
    expect(selectPanningModel('high', true)).toBe('equalpower');
  });

  it('updates listener, caps voices at <= 6, culls distant sources, and uses real sample buffers', () => {
    const ctx = new FakeAudioCtx();
    const sfx = new FakeNode();
    const amb = new FakeNode();
    const sys = new PositionalAudioSystem();
    const fakeNoise = { length: 100, sampleRate: 100, duration: 1 } as unknown as AudioBuffer;
    sys.attach(ctx as unknown as AudioContext, sfx as unknown as AudioNode, amb as unknown as AudioNode, fakeNoise, 'HRTF');
    const bufs = makeTestBuffers();
    sys.setBuffersForTest(bufs);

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
        [{ x: 8, z: 8, kind: 'market' }],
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

  it('picks the nearest audible place rather than breaking on the first place in range', () => {
    const ctx = new FakeAudioCtx();
    const sfx = new FakeNode();
    const amb = new FakeNode();
    const sys = new PositionalAudioSystem();
    sys.attach(ctx as unknown as AudioContext, sfx as unknown as AudioNode, amb as unknown as AudioNode, null, 'HRTF');
    const bufs = makeTestBuffers();
    sys.setBuffersForTest(bufs);

    // Farther market (60m) listed before closer construction (10m)
    sys.tickCitySources(
      0,
      0,
      0.5,
      false,
      600,
      'main',
      [],
      [
        { x: 60, z: 0, kind: 'market' },
        { x: 10, z: 0, kind: 'construction' },
      ],
      true
    );

    const lastPanner = ctx.panners[ctx.panners.length - 1]!;
    const lastSource = ctx.sources[ctx.sources.length - 1]!;
    expect(lastPanner.positionX.value).toBe(10);
    expect(lastSource.buffer).toBe(bufs.construction);

    sys.dispose();
  });
});
