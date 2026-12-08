import { localDigits, type Language } from '../i18n';

/** Today's net as shown on the HUD: a loss reads "-৳615" (not "৳-615") and is flagged so it can be drawn in red. */
export function netEarningsView(net: number, lang?: Language): { text: string; negative: boolean } {
  const rounded = Math.round(net);
  const negative = rounded < 0;
  return { text: `${negative ? '-' : ''}৳${localDigits(Math.abs(rounded), lang)}`, negative };
}
