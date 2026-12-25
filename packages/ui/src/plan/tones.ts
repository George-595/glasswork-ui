import { cssVar } from '@glassyard/colors';
import { PLAN_PAINT } from './paint';
import type { PlanTone } from './types';

export const PLAN_TONES: Readonly<Record<PlanTone, string>> = {
  neutral: cssVar(PLAN_PAINT.floor),
  brand: cssVar('brand-soft'),
  info: cssVar('info-soft'),
  success: cssVar('success-soft'),
  warning: cssVar('warning-soft'),
  danger: cssVar('danger-soft'),
};
