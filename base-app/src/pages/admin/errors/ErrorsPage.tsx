import { useState, useSyncExternalStore } from 'react';
import { api, type ErrorGroup, type ErrorStatus, useApiQuery } from '~/core/api';
import { navigate, subscribeToLocation } from '~/core/router';
import {
  Button,
  type Column,
  EmptyState,
  FormField,
  ListPage,
  Page,
  SegmentedControl,
  Text,
  useDataTable,
} from '~/core/ui';
import { formatDateTime } from '~/core/utils';
import { ErrorSheet } from './ErrorSheet';
import { fingerprintFromHash, phaseOf, STATUS_LABEL, STATUSES, shortRelease } from './logic';
import { ErrorStatusBadge } from './StatusBadge';

/* The Errors page: the unexpected errors this app has met, grouped by cause, with a filter for
   Open, Resolved and Muted. A row opens a drawer (frames, alert history, the spans of the latest
   failure, Resolve / Mute / Reopen). The alert's link, `/admin/errors#<fingerprint>`, opens that
   group's drawer: only a full 32-hex fingerprint counts. No message, input or person is ever in a
   group, so nothing here can show one. */
const ROUTE = '/admin/errors';
const LIMIT = 100;
const FILTER_OPTIONS = STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }));
const PAGE_SIZES = [10, 25, 50, 100] as const;
const NONE: readonly ErrorGroup[] = [];
const rowKey = (g: ErrorGroup) => g.fingerprint;

const COLUMNS: readonly Column<ErrorGroup>[] = [
  {
    key: 'location',
    header: 'Where',
    cell: (g) => (
      <Text as="span" size="small" truncate>
        {g.location}
      </Text>
    ),
  },
  { key: 'errorType', header: 'Error', cell: (g) => g.errorType },
  { key: 'count', header: 'Times', align: 'end', cell: (g) => String(g.count) },
  { key: 'lastSeenAt', header: 'Last seen', cell: (g) => formatDateTime(g.lastSeenAt) },
  { key: 'release', header: 'Release', cell: (g) => shortRelease(g.lastRelease) },
  { key: 'status', header: 'Status', cell: (g) => <ErrorStatusBadge status={g.status} /> },
];

/* The address's fragment: '' on the server and on the first client render (hydration), then the
   real one, and again on every in-app navigation or hash change. */
function subscribeToHash(onChange: () => void): () => void {
  const off = subscribeToLocation(onChange);
  window.addEventListener('hashchange', onChange);
  return () => {
    off();
    window.removeEventListener('hashchange', onChange);
  };
}
const readHash = () => window.location.hash;
const noHash = () => '';

const EMPTY_TEXT: Record<ErrorStatus, { title: string; description: string }> = {
  open: {
    title: 'No open errors',
    description:
      'Unexpected errors from requests, jobs and pages appear here, grouped by cause, when they happen.',
  },
  resolved: {
    title: 'No resolved errors',
    description: 'A group you resolve moves here. If it happens again it opens again.',
  },
  muted: {
    title: 'No muted errors',
    description: 'A muted group is kept but never raises an alert.',
  },
};

export default function ErrorsPage() {
  const [filter, setFilter] = useState<ErrorStatus>('open');
  const [paging, setPaging] = useState({ index: 0, size: 25 });
  const openFingerprint = fingerprintFromHash(
    useSyncExternalStore(subscribeToHash, readHash, noHash),
  );

  const query = useApiQuery(() => api.errors({ status: filter, limit: LIMIT }), filter);
  const [kept, setKept] = useState<readonly ErrorGroup[] | null>(null);
  if (query.status === 'success' && query.data.groups !== kept) setKept(query.data.groups);
  const phase = phaseOf(query.status);
  const groups = (query.status === 'success' ? query.data.groups : kept) ?? NONE;

  const table = useDataTable<ErrorGroup>({
    columns: COLUMNS,
    rows: groups,
    rowKey,
    rowLabel: (g) => `${g.errorType} in ${g.location}`,
    state: { pageIndex: paging.index, pageSize: paging.size },
    onStateChange: (patch) =>
      setPaging((p) => ({
        index: patch.pageSize !== undefined ? 0 : (patch.pageIndex ?? p.index),
        size: patch.pageSize ?? p.size,
      })),
    pageSizes: PAGE_SIZES,
  });

  return (
    <Page
      title="Errors"
      eyebrow="Admin"
      description="Unexpected errors, grouped by cause. Open one for where it happened, when you were told and what the request did."
      actions={
        <Button variant="outline" size="sm" onClick={query.reload}>
          Refresh
        </Button>
      }
    >
      {phase === 'ready' && (
        <Text role="status" className="sr-only">
          {`${groups.length} ${STATUS_LABEL[filter].toLowerCase()} ${groups.length === 1 ? 'error' : 'errors'}${groups.length === LIMIT ? ' (the newest 100)' : ''}`}
        </Text>
      )}
      <ListPage
        table={table}
        caption="Errors"
        toolbarLabel="Error filters"
        filters={
          <FormField label="Status" hideLabel>
            <SegmentedControl
              label="Status"
              size="sm"
              options={FILTER_OPTIONS}
              value={filter}
              onValueChange={(v) => {
                setFilter(v as ErrorStatus);
                setPaging((p) => ({ ...p, index: 0 }));
              }}
            />
          </FormField>
        }
        loading={phase === 'loading' && kept === null}
        busy={phase === 'loading' && kept !== null}
        error={
          query.status === 'error'
            ? { what: 'the errors', error: query.error, onRetry: query.reload }
            : null
        }
        pagination={kept !== null}
        onRowClick={(g) => navigate(`${ROUTE}#${g.fingerprint}`)}
        rowOpenButton
        empty={
          <EmptyState
            size="sm"
            icon="shield-check"
            title={EMPTY_TEXT[filter].title}
            description={EMPTY_TEXT[filter].description}
          />
        }
        detail={
          <ErrorSheet
            fingerprint={openFingerprint}
            onClose={() => navigate(ROUTE, { replace: true })}
            onChanged={query.reload}
          />
        }
      />
    </Page>
  );
}
