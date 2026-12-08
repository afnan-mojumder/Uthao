import { describe, expect, it } from 'vitest';
import { netEarningsView } from '../../../src/ui/hud/netEarnings';

describe('netEarningsView', () => {
  it('puts the minus sign before the taka sign and flags a loss', () => {
    expect(netEarningsView(-615.4, 'en')).toEqual({ text: '-৳615', negative: true });
  });

  it('shows a gain without a sign', () => {
    expect(netEarningsView(85, 'en')).toEqual({ text: '৳85', negative: false });
  });

  it('treats zero and tiny losses that round to zero as not negative', () => {
    expect(netEarningsView(0, 'en')).toEqual({ text: '৳0', negative: false });
    expect(netEarningsView(-0.4, 'en')).toEqual({ text: '৳0', negative: false });
  });

  it('uses Bangla digits in Bangla', () => {
    expect(netEarningsView(-165, 'bn')).toEqual({ text: '-৳১৬৫', negative: true });
  });
});
