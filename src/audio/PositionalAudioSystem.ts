import type { RoadType, WeatherKind } from '../core/types';
import { fadeOneShotBufferEdges, makeSeamlessLoopBuffer } from './AudioManager';

export interface PositionalAudioConfig {
  panningModel: PanningModelType;
}

export interface NearbyTrafficHornSource {
  x: number;
  z: number;
  kind: string;
}

export interface NearbyPlaceSource {
  x: number;
  z: number;
  kind: 'market' | 'construction';
}

export type CitySoundKey =
  | 'rickshaw_bell'
  | 'cng_horn'
  | 'car_horn'
  | 'bus_horn'
  | 'market_chatter'
  | 'construction'
  | 'tyre_road';

const CITY_SOUND_URLS: Record<CitySoundKey, { url: string; loop: boolean }> = {
  rickshaw_bell: { url: '/assets/audio/city_rickshaw_bell.wav', loop: false },
  cng_horn: { url: '/assets/audio/city_cng_horn.wav', loop: false },
  car_horn: { url: '/assets/audio/city_car_horn.wav', loop: false },
  bus_horn: { url: '/assets/audio/city_bus_horn.wav', loop: false },
  market_chatter: { url: '/assets/audio/city_market_chatter.wav', loop: true },
  construction: { url: '/assets/audio/city_construction.wav', loop: true },
  tyre_road: { url: '/assets/audio/city_tyre_road.wav', loop: true },
};

const MAX_POSITIONAL_VOICES = 6;
const MAX_AUDIO_DIST_M = 85;
const VOICE_ATTACK_S = 0.005;
const VOICE_RELEASE_S = 0.025;

export function selectPanningModel(quality: string, isMobile: boolean): PanningModelType {
  if (quality === 'low' || isMobile) return 'equalpower';
  return 'HRTF';
}

/**
 * Spatial 3D audio layer (T9.44):
 * - Updates Web Audio AudioListener from the active camera pose.
 * - Lazy-loads real CC0/CC-BY recordings for traffic horns (rickshaw bell, CNG, car, bus),
 *   market chatter, construction, and tyre/road noise.
 * - Spawns distance-culled, voice-capped (<= 6) PannerNode sources for nearby traffic and places.
 * - Drives speed-reactive bike tyre/road noise + wet/pothole surface variations.
 */
export class PositionalAudioSystem {
  private ctx: AudioContext | null = null;
  private sfxOut: AudioNode | null = null;
  private ambientOut: AudioNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private panningModel: PanningModelType = 'equalpower';

  private buffers = new Map<CitySoundKey, AudioBuffer>();
  private loadingStarted = false;
  private disposed = false;

  private activeVoices: Array<{ stopAt: number; distSq: number; stop: () => void }> = [];
  private tyreSource: AudioBufferSourceNode | null = null;
  private tyreFilter: BiquadFilterNode | null = null;
  private tyreGain: GainNode | null = null;

  private nextHornAt = 0;
  private nextPlaceAt = 0;
  private nextPotholeAt = 0;
  private rngState = 0x9e3779b9;

  public attach(
    ctx: AudioContext,
    sfxOut: AudioNode,
    ambientOut: AudioNode,
    noiseBuf: AudioBuffer | null,
    panningModel: PanningModelType
  ): void {
    this.disposed = false;
    this.ctx = ctx;
    this.sfxOut = sfxOut;
    this.ambientOut = ambientOut;
    this.noiseBuf = noiseBuf;
    this.panningModel = panningModel;

    this.ensureTyreLoop(this.buffers.get('tyre_road') ?? noiseBuf);
    this.startLazyLoad();
  }

  public setBuffersForTest(buffers: Partial<Record<CitySoundKey, AudioBuffer>>): void {
    for (const [key, buf] of Object.entries(buffers)) {
      if (buf) this.buffers.set(key as CitySoundKey, buf);
    }
    if (buffers.tyre_road) {
      this.ensureTyreLoop(buffers.tyre_road);
    }
  }

  public getLoadedBufferKeys(): CitySoundKey[] {
    return Array.from(this.buffers.keys());
  }

  private startLazyLoad(): void {
    if (this.loadingStarted) return;
    const ctx = this.ctx;
    if (!ctx || typeof fetch !== 'function' || typeof ctx.decodeAudioData !== 'function') return;
    this.loadingStarted = true;

    const entries = Object.entries(CITY_SOUND_URLS) as Array<[CitySoundKey, { url: string; loop: boolean }]>;
    void Promise.allSettled(
      entries.map(async ([key, meta]) => {
        try {
          const resp = await fetch(meta.url);
          if (!resp.ok || this.disposed || this.ctx !== ctx) return;
          const arr = await resp.arrayBuffer();
          if (this.disposed || this.ctx !== ctx) return;
          const decoded = await ctx.decodeAudioData(arr);
          if (this.disposed || this.ctx !== ctx) return;
          const processed = meta.loop
            ? makeSeamlessLoopBuffer(ctx, decoded, 45)
            : fadeOneShotBufferEdges(ctx, decoded, 5);
          this.buffers.set(key, processed);
          if (key === 'tyre_road') {
            this.ensureTyreLoop(processed);
          }
        } catch {
          // Ignore asset fetch/decode errors in headless/offline environments
        }
      })
    );
  }

  private configureLoopBounds(src: AudioBufferSourceNode, buf: AudioBuffer): void {
    src.loop = true;
    const sr = buf.sampleRate || 16000;
    const fadeSamples = Math.min(Math.floor(buf.length * 0.25), Math.max(1, Math.round(0.045 * sr)));
    if (buf.length > fadeSamples * 2) {
      src.loopStart = 0;
      src.loopEnd = (buf.length - fadeSamples) / sr;
    }
  }

  private ensureTyreLoop(buf: AudioBuffer | null): void {
    const ctx = this.ctx;
    const sfxOut = this.sfxOut;
    if (!ctx || !sfxOut || !buf || typeof ctx.createBiquadFilter !== 'function') return;

    if (this.tyreSource) {
      const oldSrc = this.tyreSource;
      const oldFilter = this.tyreFilter;
      const oldGain = this.tyreGain;
      this.tyreSource = null;
      this.tyreFilter = null;
      this.tyreGain = null;
      const now = ctx.currentTime;
      if (oldGain) {
        try {
          oldGain.gain.cancelScheduledValues?.(now);
          oldGain.gain.setValueAtTime(oldGain.gain.value, now);
          oldGain.gain.linearRampToValueAtTime(0, now + 0.06);
        } catch {
          // Ignore
        }
        oldSrc.onended = () => {
          try {
            oldSrc.disconnect();
            oldFilter?.disconnect();
            oldGain.disconnect();
          } catch {
            // Ignore
          }
        };
        try {
          oldSrc.stop(now + 0.065);
        } catch {
          try {
            oldSrc.stop();
          } catch {
            // Ignore
          }
        }
      } else {
        try {
          oldSrc.stop();
          oldSrc.disconnect();
          oldFilter?.disconnect();
        } catch {
          // Ignore
        }
      }
    }

    try {
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      this.configureLoopBounds(src, buf);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(750, now);
      filter.Q.setValueAtTime(0.8, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, now);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(sfxOut);
      src.start(now);
      this.tyreSource = src;
      this.tyreFilter = filter;
      this.tyreGain = gain;
    } catch {
      // Ignore on minimal mock contexts
    }
  }

  public setPanningModel(model: PanningModelType): void {
    this.panningModel = model;
  }

  public getPanningModel(): PanningModelType {
    return this.panningModel;
  }

  public getActiveVoiceCount(): number {
    const now = this.ctx?.currentTime ?? 0;
    this.activeVoices = this.activeVoices.filter((v) => v.stopAt > now);
    return this.activeVoices.length;
  }

  public updateListener(
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number
  ): void {
    const ctx = this.ctx;
    const l = ctx?.listener;
    if (!ctx || !l) return;
    const now = ctx.currentTime;
    if ('positionX' in l && l.positionX) {
      l.positionX.setTargetAtTime(x, now, 0.02);
      l.positionY.setTargetAtTime(y, now, 0.02);
      l.positionZ.setTargetAtTime(z, now, 0.02);
      l.forwardX.setTargetAtTime(fx, now, 0.02);
      l.forwardY.setTargetAtTime(fy, now, 0.02);
      l.forwardZ.setTargetAtTime(fz, now, 0.02);
      l.upX.setTargetAtTime(ux, now, 0.02);
      l.upY.setTargetAtTime(uy, now, 0.02);
      l.upZ.setTargetAtTime(uz, now, 0.02);
    } else if (typeof l.setPosition === 'function') {
      l.setPosition(x, y, z);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  public updateBikeSurface(
    speedMs: number,
    surfaceCondition: number,
    weather: WeatherKind,
    roadType: RoadType | null,
    playing: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.tyreGain || !this.tyreFilter) return;
    const now = ctx.currentTime;
    const absSpeed = Math.abs(speedMs);
    if (!playing || absSpeed < 0.8) {
      this.tyreGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    const speed01 = Math.min(1, absSpeed / 22);
    const isWet = weather === 'lightRain' || weather === 'heavyRain' || surfaceCondition < 0.85;
    const isPothole = surfaceCondition < 0.75;
    const roadMult = roadType === 'alley' ? 0.7 : 1.0;

    const targetGain = (0.02 + speed01 * (isWet ? 0.16 : 0.1)) * roadMult;
    const targetFreq = isWet ? 1700 + speed01 * 1100 : 620 + speed01 * 850;
    this.tyreGain.gain.setTargetAtTime(targetGain, now, 0.08);
    this.tyreFilter.frequency.setTargetAtTime(targetFreq, now, 0.08);
    if (this.tyreSource?.playbackRate) {
      this.tyreSource.playbackRate.setTargetAtTime(0.75 + speed01 * 0.55, now, 0.08);
    }

    if (isPothole && absSpeed > 4 && now >= this.nextPotholeAt && this.sfxOut && this.noiseBuf) {
      this.nextPotholeAt = now + (0.65 - speed01 * 0.3) + this.nextRand() * 0.4;
      this.playPositionalNoise(0, 0, 0, 0.09, 0.14, 'lowpass', 210, this.sfxOut, 1e6, false);
    }
  }

  public tickCitySources(
    listenerX: number,
    listenerZ: number,
    trafficDensity: number,
    isRushHour: boolean,
    _clockMinutes: number,
    roadType: RoadType | null,
    traffic: readonly NearbyTrafficHornSource[],
    places: readonly NearbyPlaceSource[],
    playing: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx || !playing || !this.sfxOut || !this.ambientOut) return;
    const now = ctx.currentTime;
    const alleyAtten = roadType === 'alley' ? 0.45 : roadType === 'main' || roadType === 'market' ? 1.15 : 0.9;

    // 1. Traffic horns (frequency scaled by trafficDensity + rush hour)
    if (now >= this.nextHornAt && traffic.length > 0) {
      const rateScale = (0.4 + trafficDensity * 0.9 + (isRushHour ? 0.45 : 0)) * alleyAtten;
      const interval = Math.max(0.45, 2.2 / Math.max(0.3, rateScale));
      this.nextHornAt = now + interval * (0.65 + this.nextRand() * 0.7);

      const startIdx = Math.floor(this.nextRand() * traffic.length);
      for (let i = 0; i < traffic.length; i++) {
        const agent = traffic[(startIdx + i) % traffic.length]!;
        const dx = agent.x - listenerX;
        const dz = agent.z - listenerZ;
        const distSq = dx * dx + dz * dz;
        if (distSq > MAX_AUDIO_DIST_M * MAX_AUDIO_DIST_M || distSq < 4) continue;
        this.spawnTrafficHorn(agent.x, agent.z, agent.kind, distSq, 0.18 * alleyAtten);
        break;
      }
    }

    // 2. Places: pick the nearest audible place (market chatter or construction)
    if (now >= this.nextPlaceAt && places.length > 0) {
      this.nextPlaceAt = now + 2.4 + this.nextRand() * 1.4;
      let bestPlace: NearbyPlaceSource | null = null;
      let bestDistSq = MAX_AUDIO_DIST_M * MAX_AUDIO_DIST_M;
      for (let i = 0; i < places.length; i++) {
        const place = places[i]!;
        const dx = place.x - listenerX;
        const dz = place.z - listenerZ;
        const distSq = dx * dx + dz * dz;
        if (distSq <= bestDistSq) {
          bestDistSq = distSq;
          bestPlace = place;
        }
      }
      if (bestPlace) {
        if (bestPlace.kind === 'market') {
          const buf = this.buffers.get('market_chatter');
          if (buf) {
            this.playPositionalSample(
              bestPlace.x,
              1.5,
              bestPlace.z,
              buf,
              2.2,
              0.16 * alleyAtten,
              this.ambientOut,
              bestDistSq,
              1.0,
              true
            );
          }
        } else if (bestPlace.kind === 'construction') {
          const buf = this.buffers.get('construction');
          if (buf) {
            this.playPositionalSample(
              bestPlace.x,
              3,
              bestPlace.z,
              buf,
              1.6,
              0.14 * alleyAtten,
              this.ambientOut,
              bestDistSq,
              1.0,
              true
            );
          }
        }
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const v of this.activeVoices) {
      try {
        v.stop();
      } catch {
        // Ignore
      }
    }
    this.activeVoices = [];
    try {
      this.tyreSource?.stop();
      this.tyreSource?.disconnect();
      this.tyreFilter?.disconnect();
      this.tyreGain?.disconnect();
    } catch {
      // Ignore
    }
    this.tyreSource = null;
    this.tyreFilter = null;
    this.tyreGain = null;
    this.ctx = null;
    this.sfxOut = null;
    this.ambientOut = null;
    this.noiseBuf = null;
    this.buffers.clear();
    this.loadingStarted = false;
  }

  private nextRand(): number {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  private createPanner(x: number, y: number, z: number): PannerNode | null {
    const ctx = this.ctx;
    if (!ctx || typeof ctx.createPanner !== 'function') return null;
    const p = ctx.createPanner();
    p.panningModel = this.panningModel;
    p.distanceModel = 'inverse';
    p.refDistance = 8;
    p.maxDistance = MAX_AUDIO_DIST_M;
    p.rolloffFactor = 1.4;
    const now = ctx.currentTime;
    if ('positionX' in p && p.positionX) {
      p.positionX.setValueAtTime(x, now);
      p.positionY.setValueAtTime(y, now);
      p.positionZ.setValueAtTime(z, now);
    } else if (typeof p.setPosition === 'function') {
      p.setPosition(x, y, z);
    }
    return p;
  }

  private registerVoice(stopAt: number, distSq: number, stopFn: () => void): boolean {
    const now = this.ctx?.currentTime ?? 0;
    this.activeVoices = this.activeVoices.filter((v) => v.stopAt > now);
    if (this.activeVoices.length >= MAX_POSITIONAL_VOICES) {
      let farthestIdx = 0;
      for (let i = 1; i < this.activeVoices.length; i++) {
        if (this.activeVoices[i]!.distSq > this.activeVoices[farthestIdx]!.distSq) {
          farthestIdx = i;
        }
      }
      if (distSq >= this.activeVoices[farthestIdx]!.distSq) return false;
      const removed = this.activeVoices.splice(farthestIdx, 1)[0];
      try {
        removed?.stop();
      } catch {
        // Ignore
      }
    }
    this.activeVoices.push({ stopAt, distSq, stop: stopFn });
    return true;
  }

  private spawnTrafficHorn(x: number, z: number, kind: string, distSq: number, vol: number): void {
    if (!this.sfxOut) return;
    let key: CitySoundKey = 'car_horn';
    let y = 1.4;
    let dur = 0.55;
    let gain = vol;
    const rate = 0.96 + this.nextRand() * 0.08;

    if (kind === 'rickshaw') {
      key = 'rickshaw_bell';
      y = 1.2;
      dur = 0.55;
      gain = vol * 0.9;
    } else if (kind === 'bus' || kind === 'truck') {
      key = 'bus_horn';
      y = 2.2;
      dur = 0.75;
      gain = vol * 1.1;
    } else if (kind === 'cng') {
      key = 'cng_horn';
      y = 1.4;
      dur = 0.5;
      gain = vol * 0.95;
    }

    const buf = this.buffers.get(key);
    if (!buf) return;
    this.playPositionalSample(x, y, z, buf, dur, gain, this.sfxOut, distSq, rate, false);
  }

  private playPositionalSample(
    x: number,
    y: number,
    z: number,
    buf: AudioBuffer,
    maxDur: number,
    vol: number,
    out: AudioNode,
    distSq: number,
    playbackRate: number,
    loop: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = loop ? maxDur : Math.min(maxDur, buf.duration || maxDur);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (loop) {
      this.configureLoopBounds(src, buf);
    } else {
      src.loop = false;
    }
    if (src.playbackRate) {
      src.playbackRate.setValueAtTime(playbackRate, now);
    }
    const gain = ctx.createGain();
    const panner = this.createPanner(x, y, z);

    const stopFn = () => {
      const t = this.ctx?.currentTime ?? now;
      try {
        gain.gain.cancelScheduledValues?.(t);
        gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.linearRampToValueAtTime(0, t + 0.012);
        src.stop(t + 0.015);
      } catch {
        try {
          src.stop();
          src.disconnect();
          gain.disconnect();
          panner?.disconnect();
        } catch {
          // Ignore
        }
      }
    };
    if (!this.registerVoice(now + dur + 0.01, distSq, stopFn)) {
      stopFn();
      return;
    }

    const fadeOutStart = Math.max(now + VOICE_ATTACK_S, now + dur - VOICE_RELEASE_S);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(vol, now + VOICE_ATTACK_S);
    gain.gain.setValueAtTime(vol, fadeOutStart);
    gain.gain.linearRampToValueAtTime(0, now + dur);

    src.connect(gain);
    if (panner) {
      gain.connect(panner);
      panner.connect(out);
    } else {
      gain.connect(out);
    }
    src.onended = () => {
      try {
        src.disconnect();
        gain.disconnect();
        panner?.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + dur + 0.005);
  }

  private playPositionalNoise(
    x: number,
    y: number,
    z: number,
    dur: number,
    vol: number,
    filterType: BiquadFilterType,
    freq: number,
    out: AudioNode,
    distSq: number,
    usePanner: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now);
    const gain = ctx.createGain();
    const panner = usePanner ? this.createPanner(x, y, z) : null;

    const stopFn = () => {
      const t = this.ctx?.currentTime ?? now;
      try {
        gain.gain.cancelScheduledValues?.(t);
        gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.linearRampToValueAtTime(0, t + 0.012);
        src.stop(t + 0.015);
      } catch {
        try {
          src.stop();
          src.disconnect();
          filter.disconnect();
          gain.disconnect();
          panner?.disconnect();
        } catch {
          // Ignore
        }
      }
    };
    if (!this.registerVoice(now + dur + 0.01, distSq, stopFn)) {
      stopFn();
      return;
    }

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(vol, now + Math.min(0.04, dur * 0.25));
    gain.gain.linearRampToValueAtTime(0, now + dur);

    src.connect(filter);
    filter.connect(gain);
    if (panner) {
      gain.connect(panner);
      panner.connect(out);
    } else {
      gain.connect(out);
    }
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
        panner?.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + dur + 0.005);
  }
}
