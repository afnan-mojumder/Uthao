import type { RoadType, VehicleKind, WeatherKind } from '../core/types';

export interface PositionalAudioConfig {
  panningModel: PanningModelType;
}

export interface NearbyTrafficHornSource {
  x: number;
  z: number;
  kind: VehicleKind;
}

export interface NearbyPlaceSource {
  x: number;
  z: number;
  kind: 'market' | 'mosque' | 'construction';
}

const MAX_POSITIONAL_VOICES = 6;
const MAX_AUDIO_DIST_M = 85;
const VOICE_ATTACK_S = 0.005;

const PRAYER_MINUTES = [300, 780, 990, 1080, 1170] as const; // 05:00, 13:00, 16:30, 18:00, 19:30

export function isPrayerTime(clockMinutes: number): boolean {
  const m = ((clockMinutes % 1440) + 1440) % 1440;
  for (let i = 0; i < PRAYER_MINUTES.length; i++) {
    if (Math.abs(m - PRAYER_MINUTES[i]!) <= 15) return true;
  }
  return false;
}

export function selectPanningModel(quality: string, isMobile: boolean): PanningModelType {
  if (quality === 'low' || isMobile) return 'equalpower';
  return 'HRTF';
}

/**
 * Spatial 3D audio layer (T9.44):
 * - Updates Web Audio AudioListener from the active camera pose.
 * - Spawns distance-culled, voice-capped (<= 6) PannerNode sources for nearby
 *   traffic horns (rickshaw bell, CNG, bus), market chatter, construction, and mosque azan.
 * - Drives speed-reactive bike tyre/road noise + wet/pothole surface variations.
 */
export class PositionalAudioSystem {
  private ctx: AudioContext | null = null;
  private sfxOut: AudioNode | null = null;
  private ambientOut: AudioNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private panningModel: PanningModelType = 'equalpower';

  private activeVoices: Array<{ stopAt: number; distSq: number; stop: () => void }> = [];
  private tyreSource: AudioBufferSourceNode | null = null;
  private tyreFilter: BiquadFilterNode | null = null;
  private tyreGain: GainNode | null = null;

  private nextHornAt = 0;
  private nextPlaceAt = 0;
  private nextAzanAt = 0;
  private nextPotholeAt = 0;
  private rngState = 0x9e3779b9;

  public attach(
    ctx: AudioContext,
    sfxOut: AudioNode,
    ambientOut: AudioNode,
    noiseBuf: AudioBuffer | null,
    panningModel: PanningModelType
  ): void {
    this.ctx = ctx;
    this.sfxOut = sfxOut;
    this.ambientOut = ambientOut;
    this.noiseBuf = noiseBuf;
    this.panningModel = panningModel;

    if (noiseBuf && !this.tyreSource && typeof ctx.createBiquadFilter === 'function') {
      try {
        const now = ctx.currentTime;
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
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
    } else if (typeof (l as AudioListener).setPosition === 'function') {
      (l as AudioListener).setPosition(x, y, z);
      (l as AudioListener).setOrientation(fx, fy, fz, ux, uy, uz);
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

    const targetGain = (0.02 + speed01 * (isWet ? 0.14 : 0.08)) * roadMult;
    const targetFreq = isWet ? 1700 + speed01 * 1100 : 620 + speed01 * 850;
    this.tyreGain.gain.setTargetAtTime(targetGain, now, 0.08);
    this.tyreFilter.frequency.setTargetAtTime(targetFreq, now, 0.08);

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
    clockMinutes: number,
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

      // Pick nearest valid candidate within MAX_AUDIO_DIST_M
      const startIdx = Math.floor(this.nextRand() * traffic.length);
      for (let i = 0; i < traffic.length; i++) {
        const agent = traffic[(startIdx + i) % traffic.length]!;
        const dx = agent.x - listenerX;
        const dz = agent.z - listenerZ;
        const distSq = dx * dx + dz * dz;
        if (distSq > MAX_AUDIO_DIST_M * MAX_AUDIO_DIST_M || distSq < 4) continue;
        this.spawnTrafficHorn(agent.x, agent.z, agent.kind, distSq, 0.14 * alleyAtten);
        break;
      }
    }

    // 2. Places: market chatter, construction, mosque azan
    if (now >= this.nextPlaceAt && places.length > 0) {
      this.nextPlaceAt = now + 1.4 + this.nextRand() * 1.4;
      for (let i = 0; i < places.length; i++) {
        const place = places[i]!;
        const dx = place.x - listenerX;
        const dz = place.z - listenerZ;
        const distSq = dx * dx + dz * dz;
        if (distSq > MAX_AUDIO_DIST_M * MAX_AUDIO_DIST_M) continue;
        if (place.kind === 'market') {
          this.playPositionalNoise(place.x, 1.5, place.z, 1.1, 0.11 * alleyAtten, 'bandpass', 820, this.ambientOut, distSq, true);
        } else if (place.kind === 'construction') {
          this.playPositionalTone(place.x, 3, place.z, 140, 0.12, 0.1, 'triangle', this.ambientOut, distSq);
        } else if (place.kind === 'mosque' && isPrayerTime(clockMinutes) && now >= this.nextAzanAt) {
          this.nextAzanAt = now + 18;
          this.playPositionalTone(place.x, 10, place.z, 329.63, 0.9, 0.08, 'sine', this.ambientOut, distSq);
        }
        break;
      }
    }
  }

  public dispose(): void {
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
      // Cull farthest voice if the new one is closer; otherwise drop the new one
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

  private spawnTrafficHorn(x: number, z: number, kind: VehicleKind, distSq: number, vol: number): void {
    if (!this.sfxOut) return;
    if (kind === 'rickshaw') {
      this.playPositionalTone(x, 1.2, z, 2480, 0.14, vol * 0.85, 'sine', this.sfxOut, distSq);
    } else if (kind === 'bus' || kind === 'truck') {
      this.playPositionalTone(x, 2.2, z, 165, 0.32, vol * 1.1, 'sawtooth', this.sfxOut, distSq);
    } else if (kind === 'cng') {
      this.playPositionalTone(x, 1.4, z, 392, 0.18, vol * 0.9, 'triangle', this.sfxOut, distSq);
    } else {
      this.playPositionalTone(x, 1.4, z, 440, 0.2, vol * 0.9, 'triangle', this.sfxOut, distSq);
    }
  }

  private playPositionalTone(
    x: number,
    y: number,
    z: number,
    freq: number,
    dur: number,
    vol: number,
    type: OscillatorType,
    out: AudioNode,
    distSq: number
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const panner = this.createPanner(x, y, z);

    const stopFn = () => {
      try {
        osc.stop();
      } catch {
        // Ignore
      }
      try {
        osc.disconnect();
        gain.disconnect();
        panner?.disconnect();
      } catch {
        // Ignore
      }
    };
    if (!this.registerVoice(now + dur + 0.01, distSq, stopFn)) {
      stopFn();
      return;
    }

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(vol, now + VOICE_ATTACK_S);
    gain.gain.exponentialRampToValueAtTime(0.001, now + Math.max(VOICE_ATTACK_S + 0.01, dur - 0.01));
    gain.gain.linearRampToValueAtTime(0, now + dur);

    osc.connect(gain);
    if (panner) {
      gain.connect(panner);
      panner.connect(out);
    } else {
      gain.connect(out);
    }
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
        panner?.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + dur + 0.005);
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
      try {
        src.stop();
      } catch {
        // Ignore
      }
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
        panner?.disconnect();
      } catch {
        // Ignore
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
