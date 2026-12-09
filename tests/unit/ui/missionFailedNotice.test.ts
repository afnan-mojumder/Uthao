import { describe, it, expect, vi, afterEach } from 'vitest';
import { deliveryNoticeSignal, showDeliveryNotice, showMissionFailedNotice } from '../../../src/ui/store';
import { t } from '../../../src/ui/i18n';

describe('mission failed notice', () => {
  it.each(['impossible', 'deadline'] as const)('shows a %s notice naming the mission and objective', (reason) => {
    showMissionFailedNotice({
      titleKey: 'mission_m4_wrong_pickup_title',
      reason,
      objectiveDescKey: 'obj_m4_survive_desc',
    });
    const n = deliveryNoticeSignal.value;
    expect(n.messageKey).toBe(`mission.failed_${reason}`);
    const text = t(n.messageKey!, n.vars as Record<string, string>);
    expect(text).toContain(t('mission_m4_wrong_pickup_title'));
    expect(text).toContain(t('obj_m4_survive_desc'));
    expect(text).not.toContain('{');
  });

  describe('visibility window', () => {
    afterEach(() => vi.useRealTimers());

    it('stays visible at 5.5 s and a delivery notice fired at 1 s does not replace it', () => {
      vi.useFakeTimers();
      vi.advanceTimersByTime(10_000); // clear any hold left by earlier tests
      showMissionFailedNotice({
        titleKey: 'mission_m4_wrong_pickup_title',
        reason: 'impossible',
        objectiveDescKey: 'obj_m4_survive_desc',
      });
      vi.advanceTimersByTime(1000);
      showDeliveryNotice('delivery.blocked_active_ride');
      vi.advanceTimersByTime(4500);
      expect(deliveryNoticeSignal.value.messageKey).toBe('mission.failed_impossible');
      vi.advanceTimersByTime(600);
      expect(deliveryNoticeSignal.value.messageKey).toBeNull();
    });
  });
});
