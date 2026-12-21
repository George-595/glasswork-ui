import type { ErrorStatus } from '~/core/api';
import { Badge } from '~/core/ui';
import { STATUS_ICON, STATUS_LABEL, STATUS_TONE } from './logic';

/* A group's status as an icon and a word, with a tone to back them up (never colour alone). */
export function ErrorStatusBadge({ status }: { status: ErrorStatus }) {
  return (
    <Badge variant={STATUS_TONE[status]} icon={STATUS_ICON[status]}>
      {STATUS_LABEL[status]}
    </Badge>
  );
}
