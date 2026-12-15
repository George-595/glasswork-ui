import { cssVar } from '@apps/colors';
import type { PlanTone } from './types';

export const PLAN_TONES: Readonly<Record<PlanTone, string>> = {
  neutral: cssVar('plan-ground'),
  brand: cssVar('brand-soft'),
  info: cssVar('info-soft'),
  success: cssVar('success-soft'),
  warning: cssVar('warning-soft'),
  danger: cssVar('danger-soft'),
};
