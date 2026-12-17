import { useState } from 'react';
import { type AgentAuditEntry, type AgentConnection, ApiError, api, useApiQuery } from '~/core/api';
import { useHydrated } from '~/core/hooks';
import { useSettings } from '~/core/settings';
import {
  Badge,
  Button,
  Code,
  type Column,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  EmptyState,
  Heading,
  Notice,
  Page,
  Panel,
  QueryView,
  Section,
  SkeletonText,
  Stack,
  Switch,
  Text,
  toast,
} from '~/core/ui';
import { formatDateTime } from '~/core/utils';

/* `/account/agents`: the agents connected to the signed-in person, and what each may do.

   - A connection is one approval on the consent page (`/connect/agent`): the agent's name, its
     address, when it was made, last used and when it ends (90 days). Revoke ends it and every
     token of it at once.
   - An agent starts read-only. Per connection, a switch per write the person could run and an
     agent may ever run (sensitive actions, ones that ask first and anything above an agent's
     role are not offered). A switch applies at once; the server checks it again on every call.
   - Recent activity: the last 50 things agents did as this person, reads included.
   - For an admin (the setting arrives only for them): the switch that turns agent access on for
     the whole workspace. Off by default.
   Every call is about the caller; no user id appears on this page. */
const OUTCOME_LABEL = {
  ok: 'Done',
  invalid: 'Bad input',
  refused: 'Refused',
  error: 'Failed',
} as const;
const OUTCOME_TONE = {
  ok: 'success',
  invalid: 'warning',
  refused: 'warning',
  error: 'danger',
} as const;

/* Why a call was not done, in words. */
const CODE_NOTE: Record<string, string> = {
  not_granted: 'You have not allowed this change yet',
  sensitive: 'Only you can do this, in the app',
  needs_approval: 'Needs your approval in the app',
  unknown_tool: 'Not available to agents',
};

function hostOf(clientId: string): string {
  try {
    return new URL(clientId).host;
  } catch {
    return clientId;
  }
}

export default function AgentAccessPage() {
  const connections = useApiQuery(() => api.agentConnections(), 'connections');
  const audit = useApiQuery(() => api.agentAudit().then((r) => r.entries), 'audit');
  const enabled = connections.status === 'success' ? connections.data.enabled : null;

  return (
    <Page
      title="Agent access"
      description="Agents you have connected (Claude Code, any MCP client) act as you. They start read-only; you allow each change."
    >
      <Stack gap={6}>
        <WorkspaceSwitch onChanged={connections.reload} />
        {enabled === false && (
          <Notice tone="info" title="Agent access is off for this workspace">
            Agents cannot sign in or run anything until an admin turns it on. You can still see and
            end what you connected.
          </Notice>
        )}
        <Panel>
          <Section
            title="Connections"
            description="Each one is an approval you gave. Disconnect it and the agent stops at once."
          >
            <QueryView
              query={connections}
              what="your agent connections"
              loading={<SkeletonText lines={5} />}
              isEmpty={(d) => d.connections.length === 0}
              empty={<NoConnections />}
            >
              {(d) => (
                <Stack gap={4}>
                  {d.connections.map((c) => (
                    <Connection
                      key={c.id}
                      connection={c}
                      onEnded={() => {
                        connections.reload();
                        audit.reload();
                      }}
                    />
                  ))}
                </Stack>
              )}
            </QueryView>
          </Section>
        </Panel>
        <Panel>
          <Section
            title="Recent activity"
            description="The last 50 things your agents did as you, reads included."
          >
            <QueryView
              query={audit}
              what="recent agent activity"
              loading={<SkeletonText lines={5} />}
            >
              {(entries) => <Activity entries={entries} />}
            </QueryView>
          </Section>
        </Panel>
      </Stack>
    </Page>
  );
}

/* Admins only: `agents.enabled` is sent to no one else, so the switch is simply not there for them. */
function WorkspaceSwitch({ onChanged }: { onChanged: () => void }) {
  const settings = useSettings();
  const [saving, setSaving] = useState(false);
  const on = settings.values['agents.enabled'];
  if (on === undefined) return null;
  return (
    <Panel>
      <Section title="For this workspace" description="Only admins see this.">
        <Switch
          label="Let agents connect"
          description="Off by default. Turning it off stops every connected agent at once; their connections are kept."
          checked={on}
          disabled={saving}
          onCheckedChange={async (next) => {
            setSaving(true);
            try {
              await settings.save({ 'agents.enabled': next });
              onChanged();
              toast.success(next ? 'Agent access is on' : 'Agent access is off');
            } catch (err) {
              toast.error('Couldn’t change agent access', {
                description: err instanceof ApiError ? err.message : 'Try again in a moment.',
              });
            } finally {
              setSaving(false);
            }
          }}
        />
      </Section>
    </Panel>
  );
}

function NoConnections() {
  const hydrated = useHydrated();
  return (
    <EmptyState
      size="sm"
      icon="bot"
      title="No agents connected"
      description={
        hydrated ? (
          <>
            In Claude Code, add this server: <Code>{`${window.location.origin}/api/mcp`}</Code>. It
            asks you to approve here.
          </>
        ) : (
          'Add this app’s /api/mcp address to your agent. It asks you to approve here.'
        )
      }
    />
  );
}

function Connection({ connection, onEnded }: { connection: AgentConnection; onEnded: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const host = hostOf(connection.clientId);
  return (
    <Stack gap={4}>
      <Stack gap={1}>
        <Heading level={3} size={4}>
          {connection.label}
        </Heading>
        <Text size="small" tone="muted">
          {connection.clientName} · {host}
        </Text>
      </Stack>
      <DescriptionList
        columns={2}
        items={[
          { term: 'Connected', detail: formatDateTime(connection.createdAt) },
          {
            term: 'Last used',
            detail: connection.lastUsedAt ? formatDateTime(connection.lastUsedAt) : 'Not yet',
          },
          { term: 'Ends', detail: formatDateTime(connection.expiresAt) },
        ]}
      />
      <Writes connectionId={connection.id} name={connection.label} />
      <div>
        <Button variant="outline" onClick={() => setConfirming(true)}>
          Disconnect {connection.label}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Disconnect ${connection.label}?`}
        description="It stops at once and has to be approved again to come back."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => {
          try {
            await api.revokeAgentConnection(connection.id);
            toast.success('Disconnected', { description: connection.label });
            setConfirming(false);
            onEnded();
          } catch (err) {
            setConfirming(false);
            toast.error('Couldn’t disconnect it', {
              description: err instanceof ApiError ? err.message : 'Try again in a moment.',
            });
            onEnded();
          }
        }}
      />
    </Stack>
  );
}

/* The writes this person could allow, each a switch that applies at once. */
function Writes({ connectionId, name }: { connectionId: string; name: string }) {
  const query = useApiQuery(
    () => api.agentGrants(connectionId).then((r) => r.writes),
    connectionId,
  );
  return (
    <Stack gap={3}>
      <Heading level={4} size={4}>
        What {name} may change or open
      </Heading>
      <Text size="small" tone="muted">
        Everything is off until you turn it on. Reading is allowed, except your files, which are
        listed here; sign-in, passwords, sessions, users and settings are never open to an agent.
      </Text>
      <QueryView
        query={query}
        what="the changes you can allow"
        loading={<SkeletonText lines={3} />}
      >
        {(writes) => (
          <WriteSwitches key={JSON.stringify(writes)} connectionId={connectionId} saved={writes} />
        )}
      </QueryView>
    </Stack>
  );
}

function WriteSwitches({
  connectionId,
  saved,
}: {
  connectionId: string;
  saved: { name: string; title: string; description: string; granted: boolean }[];
}) {
  const [granted, setGranted] = useState(
    () => new Set(saved.filter((w) => w.granted).map((w) => w.name)),
  );
  const [busy, setBusy] = useState<string | null>(null);

  async function set(action: string, on: boolean) {
    setBusy(action);
    setGranted((prev) => {
      const next = new Set(prev);
      if (on) next.add(action);
      else next.delete(action);
      return next;
    });
    try {
      if (on) await api.grantAgentWrite(connectionId, action);
      else await api.revokeAgentWrite(connectionId, action);
    } catch (err) {
      // put the switch back: nothing changed
      setGranted((prev) => {
        const next = new Set(prev);
        if (on) next.delete(action);
        else next.add(action);
        return next;
      });
      toast.error('Couldn’t change that', {
        description: err instanceof ApiError ? err.message : 'Try again in a moment.',
      });
    } finally {
      setBusy(null);
    }
  }

  if (saved.length === 0) {
    return <Text size="small">There is nothing an agent could change for you.</Text>;
  }
  return (
    <Stack gap={2}>
      {saved.map((w) => (
        <Switch
          key={w.name}
          label={w.title}
          description={w.description}
          checked={granted.has(w.name)}
          disabled={busy === w.name}
          onCheckedChange={(on) => void set(w.name, on)}
        />
      ))}
    </Stack>
  );
}

const COLUMNS: readonly Column<AgentAuditEntry>[] = [
  { key: 'at', header: 'When', cell: (e) => formatDateTime(e.at), sortValue: (e) => e.at },
  { key: 'action', header: 'Action', cell: (e) => <Code>{e.action}</Code> },
  {
    key: 'effect',
    header: 'Kind',
    cell: (e) => (e.effect === 'write' ? 'Change' : 'Read'),
    sortValue: (e) => e.effect,
  },
  {
    key: 'outcome',
    header: 'Result',
    cell: (e) =>
      e.outcome ? (
        <Badge variant={OUTCOME_TONE[e.outcome]}>{OUTCOME_LABEL[e.outcome]}</Badge>
      ) : (
        <Badge variant="neutral">Unfinished</Badge>
      ),
    sortValue: (e) => e.outcome ?? '',
  },
  {
    key: 'code',
    header: 'Note',
    cell: (e) => (e.code ? (CODE_NOTE[e.code] ?? e.code) : ''),
    sortValue: (e) => e.code ?? '',
  },
];

function Activity({ entries }: { entries: AgentAuditEntry[] }) {
  return (
    <DataTable
      caption="Recent agent activity"
      columns={COLUMNS}
      rows={entries}
      rowKey={(e) => e.id}
      pageSize={10}
      emptyText="Nothing yet. Every call an agent makes shows here."
    />
  );
}
