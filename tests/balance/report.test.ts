import { it } from 'vitest';
import { writeBalanceReport } from '../../scripts/balance-report';

// Only runs under `npm run balance:report`.
it.skipIf(!process.env.BALANCE_REPORT)('regenerates docs/BALANCE.md', { timeout: 300000 }, () => {
  writeBalanceReport();
});
