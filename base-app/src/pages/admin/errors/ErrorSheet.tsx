import { type ReactNode, useState } from 'react';
import {
  ApiError,
  api,
  type ErrorDetail,
  type ErrorStatus,
  useApiQuery,
  useQuiet,
} from '~/core/api';
import {
  Badge,
  Button,
  Code,
  DetailSection,
  DetailSheet,
  Notice,
  Stack,
  Text,
  TreeView,
  toast,
} from '~/core/ui';
import { formatDateTime } from '~/core/utils';
import {
  alertDetail,
  branchIds,
  REASON_LABEL,
  type SpanNode,
  shortRelease,
  spanTree,
  transitionsFrom,
} from './logic';
import { ErrorStatusBadge } from './StatusBadge';

/* One error group, in a drawer: where and what, the frames, the alert history, the spans of its
   latest failure, and Resolve, Mute and Reopen. A change names the status the person saw (`from`);
   if someone changed it first, nothing is done and the drawer says so and shows the real status.
   It loads its own group by fingerprint, so a deep link works whichever filter the list shows. */
export interface ErrorSheetProps {
  /** The full fingerprint to show, or null for closed. */
  fingerprint: string | null;
  onClose: () => void;
  /** A status changed (or someone else changed it): the list should read again. */
  onChanged: () => void;
}

const STALE = 'Someone changed this first.';

function toNodes(nodes: readonly SpanNode[]): {
  id: string;
  label: string;
  badge: ReactNode;
  children?: ReturnType<typeof toNodes>;
}[] {
  return nodes.map((n) => ({
    id: n.id,
    label: n.name,
    badge: n.failed ? (
      <Badge variant="danger">{`error · ${n.ms} ms`}</Badge>
    ) : (
      <Badge variant="neutral">{`${n.ms} ms`}</Badge>
    ),
    ...(n.children ? { children: toNodes(n.children) } : {}),
  }));
}

export function ErrorSheet({ fingerprint, onClose, onChanged }: ErrorSheetProps) {
  // The target of a change in flight: one value, and the buttons wait while it is set.
  const [changing, setChanging] = useState<ErrorStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // `useQuiet` keeps the group on screen while a change reloads it; a different group never shows
  // the last one's data (it is checked against the fingerprint asked for).
  const fetched = useQuiet(
    useApiQuery(async (): Promise<ErrorDetail | null> => {
      if (!fingerprint) return null;
      const { ok: _ok, ...detail } = await api.errorGroup(fingerprint);
      return detail;
    }, fingerprint ?? ''),
  );
  const query =
    fetched.status === 'success' && fetched.data && fetched.data.fingerprint !== fingerprint
      ? ({ status: 'loading', reload: fetched.reload } as const)
      : fetched;
  const detail: ErrorDetail | null = query.status === 'success' ? query.data : null;

  async function change(to: ErrorStatus) {
    if (!detail || changing) return;
    setChanging(to);
    setNotice(null);
    try {
      const r = await api.setErrorStatus(detail.fingerprint, detail.status, to);
      if (!r.changed) setNotice(STALE);
      onChanged();
      query.reload();
    } catch (err) {
      toast.error('Couldn’t change the error', {
        description: err instanceof ApiError ? err.message : 'Try again in a moment.',
      });
    } finally {
      setChanging(null);
    }
  }

  const tree = detail ? spanTree(detail.sample) : [];
  const close = () => {
    setNotice(null);
    onClose();
  };

  return (
    <DetailSheet
      open={fingerprint !== null}
      onOpenChange={(open) => !open && close()}
      title={detail ? detail.location : 'Error'}
      subtitle={detail ? detail.errorType : undefined}
      badges={detail ? <ErrorStatusBadge status={detail.status} /> : undefined}
      loading={fingerprint !== null && query.status === 'loading'}
      error={query.status === 'error' ? query.error : undefined}
      what="this error"
      onRetry={query.reload}
      actions={
        detail
          ? transitionsFrom(detail.status).map((t, i) => (
              <Button
                key={t.to}
                variant={i === 0 ? 'primary' : 'outline'}
                aria-disabled={changing !== null}
                onClick={() => void change(t.to)}
              >
                {changing === t.to ? t.busy : t.label}
              </Button>
            ))
          : undefined
      }
    >
      {detail && (
        <Stack gap={5}>
          {notice && <Notice tone="warning">{notice}</Notice>}
          <DetailSection
            title="Error"
            columns={2}
            items={[
              { term: 'Where', detail: detail.location },
              { term: 'Source', detail: detail.source },
              { term: 'Times seen', detail: String(detail.count) },
              { term: 'First seen', detail: formatDateTime(detail.firstSeenAt) },
              { term: 'Last seen', detail: formatDateTime(detail.lastSeenAt) },
              { term: 'First release', detail: shortRelease(detail.firstRelease) },
              { term: 'Last release', detail: shortRelease(detail.lastRelease) },
              { term: 'Fingerprint', detail: <Code>{detail.fingerprint}</Code> },
              ...(detail.lastTraceId
                ? [{ term: 'Trace', detail: <Code>{detail.lastTraceId}</Code> }]
                : []),
              ...(detail.lastRequestId
                ? [{ term: 'Request', detail: <Code>{detail.lastRequestId}</Code> }]
                : []),
            ]}
          />
          <DetailSection title="Frames">
            {detail.frames.length > 0 ? (
              <Code block aria-label="In-app frames">
                {detail.frames.join('\n')}
              </Code>
            ) : (
              <Text size="small" tone="muted">
                No in-app frames were kept for this error.
              </Text>
            )}
          </DetailSection>
          <DetailSection
            title="Alerts"
            items={
              detail.alerts.length > 0
                ? detail.alerts.map((a) => ({
                    term: REASON_LABEL[a.reason],
                    detail: alertDetail(a),
                  }))
                : undefined
            }
          >
            {detail.alerts.length === 0 && (
              <Text size="small" tone="muted">
                No alert was raised for this error.
              </Text>
            )}
          </DetailSection>
          <DetailSection title="Latest failure">
            {tree.length > 0 ? (
              <TreeView
                label="Spans of the latest failure"
                items={toNodes(tree)}
                expanded={branchIds(tree)}
              />
            ) : (
              <Text size="small" tone="muted">
                No spans were kept for this error.
              </Text>
            )}
          </DetailSection>
        </Stack>
      )}
    </DetailSheet>
  );
}
