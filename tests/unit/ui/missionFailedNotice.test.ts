import { describe, it, expect } from 'vitest';
import { deliveryNoticeSignal, showMissionFailedNotice } from '../../../src/ui/store';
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
});
