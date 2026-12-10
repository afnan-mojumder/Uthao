import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventBus, type GameEvents } from '../../../src/core/events';
import {
  bindEventBusToStore,
  deliveryNoticeSignal,
  missionFailedNoticeSignal,
  showDeliveryNotice,
  showMissionFailedNotice,
} from '../../../src/ui/store';
import { t } from '../../../src/ui/i18n';

describe('mission failed notice', () => {
  it.each(['impossible', 'deadline'] as const)('shows a %s notice naming the mission and objective', (reason) => {
    showMissionFailedNotice({
      titleKey: 'mission_m4_wrong_pickup_title',
      reason,
      objectiveDescKey: 'obj_m4_survive_desc',
    });
    const n = missionFailedNoticeSignal.value;
    expect(n.messageKey).toBe(`mission.failed_${reason}`);
    const text = t(n.messageKey!, n.vars as Record<string, string>);
    expect(text).toContain(t('mission_m4_wrong_pickup_title'));
    expect(text).toContain(t('obj_m4_survive_desc'));
    expect(text).not.toContain('{');
  });

  describe('visibility window', () => {
    afterEach(() => vi.useRealTimers());

    it('stays visible at 5.5 s and a delivery notice fired immediately or at 1 s does not replace it nor get dropped', () => {
      vi.useFakeTimers();
      vi.advanceTimersByTime(10_000); // clear any hold left by earlier tests
      showMissionFailedNotice({
        titleKey: 'mission_m4_wrong_pickup_title',
        reason: 'impossible',
        objectiveDescKey: 'obj_m4_survive_desc',
      });
      // Immediately after mission/failed, delivery / UI refusal notices must still show!
      showDeliveryNotice('panel.refuse_moving');
      expect(deliveryNoticeSignal.value.messageKey).toBe('panel.refuse_moving');
      expect(missionFailedNoticeSignal.value.messageKey).toBe('mission.failed_impossible');

      vi.advanceTimersByTime(1000);
      showDeliveryNotice('delivery.blocked_active_ride');
      expect(deliveryNoticeSignal.value.messageKey).toBe('delivery.blocked_active_ride');
      expect(missionFailedNoticeSignal.value.messageKey).toBe('mission.failed_impossible');

      vi.advanceTimersByTime(4500);
      expect(missionFailedNoticeSignal.value.messageKey).toBe('mission.failed_impossible');
      expect(deliveryNoticeSignal.value.messageKey).toBeNull();
      vi.advanceTimersByTime(600);
      expect(missionFailedNoticeSignal.value.messageKey).toBeNull();
    });

    it('state/restored resets noticeHeldUntil and shows save.unsettled_trip_cancelled even within 3.2 s of a held notice or mission/failed', () => {
      vi.useFakeTimers();
      const bus = new EventBus<GameEvents>();
      const unbind = bindEventBusToStore(bus);
      try {
        showMissionFailedNotice({
          titleKey: 'mission_m4_wrong_pickup_title',
          reason: 'impossible',
          objectiveDescKey: 'obj_m4_survive_desc',
        });
        showDeliveryNotice('delivery.completed', { amount: 100 }, 6000);
        vi.advanceTimersByTime(500);
        bus.emit('state/restored', { unsettledTripCancelled: true });
        expect(deliveryNoticeSignal.value.messageKey).toBe('save.unsettled_trip_cancelled');
      } finally {
        unbind();
      }
    });
  });
});
