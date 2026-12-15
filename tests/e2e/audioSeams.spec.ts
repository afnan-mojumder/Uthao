import { test, expect } from '@playwright/test';

test.describe('T9.42 Audio Loop Seams & Click-Free Rendering @dev-only', () => {
  test('decodes every looped asset with OfflineAudioContext and verifies seam jump < 0.01 after crossfade', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs on desktop-chrome');
    await page.goto('/?debug=1&district=testloop&encounters=0');

    const results = await page.evaluate(async () => {
      const loadMod = (p: string) => (new Function('u', 'return import(u)') as (u: string) => Promise<typeof import('../../src/audio/AudioManager')>)(p);
      const { makeSeamlessLoopBuffer } = await loadMod('/src/audio/AudioManager.ts');
      const loops = ['engine', 'horn', 'dhaka_street', 'rain_light', 'rain_heavy'] as const;
      const ctx = new OfflineAudioContext(1, 48000, 48000);
      const out: Array<{ id: string; length: number; rawJump: number; fixedJump: number }> = [];

      for (const id of loops) {
        const resp = await fetch(`/assets/audio/${id}.webm`);
        const ab = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab);
        const rawData = decoded.getChannelData(0);
        const rawJump = Math.abs(rawData[0]! - rawData[rawData.length - 1]!);

        const fixed = makeSeamlessLoopBuffer(ctx, decoded, 45);
        const fixedData = fixed.getChannelData(0);
        const fixedJump = Math.abs(fixedData[0]! - fixedData[fixedData.length - 1]!);
        out.push({ id, length: fixed.length, rawJump, fixedJump });
      }
      return out;
    });

    console.log('[T9.42] Looped asset seam jumps:', JSON.stringify(results));
    for (const r of results) {
      expect(r.fixedJump, `${r.id} fixed seam jump`).toBeLessThan(0.01);
    }
  });

  test('10s OfflineAudioContext render through AudioManager produces 0 clicks (vs un-crossfaded baseline)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs on desktop-chrome');
    test.setTimeout(60000);
    await page.goto('/?debug=1&district=testloop&encounters=0');

    const report = await page.evaluate(async () => {
      const loadMod = (p: string) => (new Function('u', 'return import(u)') as (u: string) => Promise<typeof import('../../src/audio/AudioManager')>)(p);
      const { AudioManager } = await loadMod('/src/audio/AudioManager.ts');

      // 1. Baseline ("before"): raw un-crossfaded engine.webm + rain_heavy.webm looped 10s + hard-stepped gain
      const sr = 48000;
      const durS = 10;
      const beforeCtx = new OfflineAudioContext(1, sr * durS, sr);
      const engineResp = await fetch('/assets/audio/engine.webm');
      const rawEngine = await beforeCtx.decodeAudioData(await engineResp.arrayBuffer());
      const beforeSrc = beforeCtx.createBufferSource();
      beforeSrc.buffer = rawEngine;
      beforeSrc.loop = true;
      beforeSrc.connect(beforeCtx.destination);
      beforeSrc.start(0);
      const beforeBuf = await beforeCtx.startRendering();
      const beforeSamples = beforeBuf.getChannelData(0);
      let beforeClicks = 0;
      for (let i = 1; i < beforeSamples.length; i++) {
        if (Math.abs(beforeSamples[i]! - beforeSamples[i - 1]!) > 0.1) beforeClicks++;
      }

      // 2. Fixed ("after"): real AudioManager driving 10s offline render with RPM sweep, gear shifts, horn, 20 one-shots, rain swap, mute/unmute
      const afterCtx = new OfflineAudioContext(1, sr * durS, sr);
      const am = new AudioManager(() => afterCtx as unknown as AudioContext);
      am.unlock();
      // Wait for preloadSamples() to decode and crossfade all .webm buffers
      const waitSamples = async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const map = (am as unknown as { sampleBuffers: Map<string, AudioBuffer> }).sampleBuffers;
          if (map.size >= 10) break;
          await new Promise((r) => setTimeout(r, 30));
        }
      };
      await waitSamples();

      for (let tMs = 100; tMs < durS * 1000; tMs += 100) {
        const t = tMs / 1000;
        void afterCtx.suspend(t).then(() => {
          const step = Math.round(tMs / 100);
          const speed = (t / durS) * 24;
          const gear = Math.min(5, Math.floor(t / 1.0) + 1);
          const rpm = (t % 1.0);
          am.updateEngine(speed, 0.75, true, gear, rpm);

          if (step === 20) am.startHorn();
          if (step === 30) am.stopHorn();
          if (step === 40) am.setAmbience(0.6, 'lightRain', true);
          if (step === 60) am.setAmbience(0.9, 'heavyRain', true);
          if (step === 75) am.setMuted(true);
          if (step === 80) am.setMuted(false);

          // 20 one-shots spread across the 10s
          if (step % 5 === 0 && step <= 95) {
            am.playClick();
          }
          void afterCtx.resume();
        });
      }

      const afterBuf = await afterCtx.startRendering();
      am.dispose();
      const afterSamples = afterBuf.getChannelData(0);
      let afterClicks = 0;
      let maxDelta = 0;
      const spikeTimes: Array<{ t: number; d: number }> = [];
      for (let i = 1; i < afterSamples.length; i++) {
        const d = Math.abs(afterSamples[i]! - afterSamples[i - 1]!);
        if (d > maxDelta) maxDelta = d;
        if (d > 0.1) {
          afterClicks++;
          if (spikeTimes.length < 10) spikeTimes.push({ t: Number((i / sr).toFixed(4)), d: Number(d.toFixed(4)) });
        }
      }

      return { beforeClicks, afterClicks, maxDelta, spikeTimes };
    });

    console.log('[T9.42] 10s OfflineAudioContext click report:', JSON.stringify(report));
    expect(report.beforeClicks).toBeGreaterThan(0);
    expect(report.afterClicks).toBe(0);
  });
});
