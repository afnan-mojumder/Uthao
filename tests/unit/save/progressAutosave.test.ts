import { describe, it, expect } from 'vitest';
import { SaveSystem, MemoryStorageAdapter } from '../../../src/sim/save/SaveSystem';
import { GameManager } from '../../../src/sim/GameManager';

function newGame(): GameManager {
  return new GameManager({ seed: 11, mode: 'career', data: {} as never });
}

function savedMinutes(system: SaveSystem): number | null {
  const res = system.load('auto');
  return res.success ? res.save.clock.minutes : null;
}

// Live playtest 2026-12-08: crashes cancelled every ride, so nothing triggered an
// autosave for nine game hours and a reload went back to the morning.
describe('progress autosave (T9.34)', () => {
  it('an in-game hour passing writes the autosave', () => {
    // Arrange
    const gm = newGame();
    const system = new SaveSystem(new MemoryStorageAdapter());
    system.bindAutosave(gm, undefined, () => true);
    gm.clock.minutes = 10 * 60 + 5;

    // Act
    gm.bus.emit('clock/hour', { hour: 10 });

    // Assert
    expect(savedMinutes(system)).toBe(10 * 60 + 5);
  });

  it('a cancelled ride writes the autosave', () => {
    // Arrange
    const gm = newGame();
    const system = new SaveSystem(new MemoryStorageAdapter());
    system.bindAutosave(gm, undefined, () => true);
    gm.clock.minutes = 8 * 60 + 46;

    // Act
    gm.bus.emit('ride/cancelled', { requestId: 'r1', by: 'system', reason: 'accident' });

    // Assert
    expect(savedMinutes(system)).toBe(8 * 60 + 46);
  });

  it('does not save on the title screen', () => {
    // Arrange
    const gm = newGame();
    const system = new SaveSystem(new MemoryStorageAdapter());
    system.bindAutosave(gm, undefined, () => false);

    // Act
    gm.bus.emit('clock/hour', { hour: 9 });
    gm.bus.emit('ride/cancelled', { requestId: 'r1', by: 'system', reason: 'accident' });

    // Assert
    expect(savedMinutes(system)).toBeNull();
  });

  it('does not save on every hour of a sleep fast-forward', () => {
    // Arrange
    const gm = newGame();
    const system = new SaveSystem(new MemoryStorageAdapter());
    system.bindAutosave(gm, undefined, () => true);
    gm.inFastForward = true;

    // Act
    gm.bus.emit('clock/hour', { hour: 3 });

    // Assert
    expect(savedMinutes(system)).toBeNull();
  });
});
