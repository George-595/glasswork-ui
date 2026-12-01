import type { JobStatus } from '~/core/api';
import { Badge } from '~/core/ui';
import { STATUS_LABEL } from './statuses';

const STATUS_TONE = {
  queued: 'info',
  running: 'brand',
  succeeded: 'up',
  failed: 'warning',
  dead: 'down',
} as const;

/* A job's status as a word first and a tone second (never colour alone). */
export function JobStatusBadge({ status }: { status: JobStatus }) {
  return <Badge variant={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}
