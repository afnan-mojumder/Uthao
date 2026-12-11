import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('preact/hooks', () => ({
  useState: <T>(init: T | (() => T)) => [
    typeof init === 'function' ? (init as () => T)() : init,
    vi.fn(),
  ],
  useRef: <T>(init: T) => ({ current: init }),
  useEffect: () => {},
}));

import {
  screenSignal,
  pausedSignal,
  settingsSignal,
  saveSettings,
  loadSettings,
  DEFAULT_SETTINGS,
  setMenuDispatchers,
  onStartNewCareerCallback,
  onContinueCareerCallback,
  onStartEndlessCallback,
  onResumeGameCallback,
  onSetWaypointCallback,
} from '../../../src/ui/store';
import { MainMenu } from '../../../src/ui/menus/MainMenu';
import { Settings } from '../../../src/ui/menus/Settings';
import { Pause } from '../../../src/ui/menus/Pause';
import { ModalPanel } from '../../../src/ui/components';
import { t, setLanguage } from '../../../src/ui/i18n';

describe('T3.10 Menus & Settings Store', () => {
  beforeEach(() => {
    screenSignal.value = 'title';
    pausedSignal.value = false;
    setLanguage('bn');
    saveSettings({ ...DEFAULT_SETTINGS });
  });

  it('updates screenSignal and pausedSignal transitions', () => {
    expect(screenSignal.value).toBe('title');
    expect(pausedSignal.value).toBe(false);

    screenSignal.value = 'game';
    expect(screenSignal.value).toBe('game');

    screenSignal.value = 'pause';
    pausedSignal.value = true;
    expect(screenSignal.value).toBe('pause');
    expect(pausedSignal.value).toBe(true);

    screenSignal.value = 'map';
    expect(screenSignal.value).toBe('map');
  });

  it('dispatches menu callbacks for career, endless, resume, and waypoint', () => {
    const mockNewCareer = vi.fn();
    const mockContinue = vi.fn();
    const mockEndless = vi.fn();
    const mockResume = vi.fn();
    const mockWaypoint = vi.fn();

    setMenuDispatchers(mockNewCareer, mockContinue, mockEndless, mockResume, mockWaypoint);

    onStartNewCareerCallback?.();
    expect(mockNewCareer).toHaveBeenCalledTimes(1);

    onContinueCareerCallback?.();
    expect(mockContinue).toHaveBeenCalledTimes(1);

    onStartEndlessCallback?.();
    expect(mockEndless).toHaveBeenCalledTimes(1);

    onResumeGameCallback?.();
    expect(mockResume).toHaveBeenCalledTimes(1);

    onSetWaypointCallback?.('poi_mirpara_garage');
    expect(mockWaypoint).toHaveBeenCalledWith('poi_mirpara_garage');
  });

  it('loads and saves settings with custom values', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      language: 'en',
      quality: 'high',
      masterVolume: 0.5,
      tiltControls: true,
      colorblindRoute: true,
    });

    expect(settingsSignal.value.language).toBe('en');
    expect(settingsSignal.value.quality).toBe('high');
    expect(settingsSignal.value.masterVolume).toBe(0.5);
    expect(settingsSignal.value.tiltControls).toBe(true);
    expect(settingsSignal.value.colorblindRoute).toBe(true);

    const loaded = loadSettings();
    expect(loaded.quality).toBe('high');
  });

  it('provides bilingual strings for MainMenu, Settings, and Pause', () => {
    setLanguage('bn');
    expect(t('menu.title')).toBe('উঠাও');
    expect(t('menu.new_career')).toBe('নতুন ক্যারিয়ার');
    expect(t('settings.title')).toBe('গেম সেটিংস');
    expect(t('pause.title')).toBe('খেলা সাময়িক বিরতি');

    setLanguage('en');
    expect(t('menu.title')).toBe('UTHAO');
    expect(t('menu.new_career')).toBe('New Career');
    expect(t('settings.title')).toBe('Game Settings');
    expect(t('pause.title')).toBe('Game Paused');
  });

  it('renders MainMenu vnode with options', () => {
    const onNewCareer = vi.fn();
    const onContinue = vi.fn();
    const onEndless = vi.fn();
    const onOpenSettings = vi.fn();

    const vnode = MainMenu({
      hasSave: true,
      onNewCareer,
      onContinue,
      onEndless,
      onOpenSettings,
    });

    expect(vnode).not.toBeNull();
    expect(vnode?.props['data-testid']).toBe('main-menu');
  });

  it('renders Settings vnode when open and null when closed', () => {
    expect(Settings({ isOpen: false })).toBeNull();

    const vnode = Settings({
      isOpen: true,
      initialTab: 'general',
    });

    expect(vnode).not.toBeNull();
    expect(vnode?.type).toBe(ModalPanel);
    expect(vnode?.props['data-testid']).toBe('settings-screen');
  });

  it('renders Pause vnode when open and null when closed', () => {
    expect(Pause({ isOpen: false })).toBeNull();

    const vnode = Pause({
      isOpen: true,
    });

    expect(vnode).not.toBeNull();
    expect(vnode?.type).toBe(ModalPanel);
    expect(vnode?.props['data-testid']).toBe('pause-menu');
  });
  it('renders Credits modal with truthful CC0/procedural assets, OFL typography, custom 2.5D physics, and zero-tracking privacy notice (P8.3)', () => {
    setLanguage('en');
    const vnode = MainMenu({
      hasSave: false,
      showCredits: true,
    });

    expect(vnode).not.toBeNull();
    const json = JSON.stringify(vnode, (k, v) => (k === '__source' || k === '__self' ? undefined : v));
    expect(json).toContain('credits-modal');
    expect(json).toContain('Kenney');
    expect(json).toContain('CC0');
    expect(json).toContain('Procedural Dhaka 3D Geometry');
    expect(json).toContain('Open Font License (OFL-1.1)');
    expect(json).toContain('Hind Siliguri');
    expect(json).toContain('Three.js');
    expect(json).toContain('Custom 2.5D Physics Engine');
    expect(json).toContain('localStorage');
    expect(json).not.toContain('Rapier');
    expect(json).not.toContain('rapier');
    expect(json).not.toContain('DeepMind');
    expect(json).not.toContain('Antigravity');
    expect(json).not.toContain('OpenGameArt');
  });

  it('disables pause-btn-end-shift and renders localized blocked reason when endShiftEarly unavailable', () => {
    setLanguage('en');
    const vnode = Pause({
      isOpen: true,
      onEndShiftEarly: vi.fn(),
      endShiftBlockedKey: 'pause.end_shift_blocked_early',
    });
    const json = JSON.stringify(vnode, (k, v) => (k === '__source' || k === '__self' ? undefined : v));
    expect(json).toContain('pause-btn-end-shift');
    expect(json).toContain('"disabled":true');
    expect(json).toContain('pause-end-shift-notice');
  });
});
