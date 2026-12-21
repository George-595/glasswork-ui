import { useEffect, useState } from 'react';
import {
  type AgentApproval,
  type AgentAuditEntry,
  type AgentConnection,
  ApiError,
  api,
  type Role,
  useApiQuery,
} from '~/core/api';
import { useHydrated } from '~/core/hooks';
import { useSettings } from '~/core/settings';
import {
  Badge,
  Button,
  Cluster,
  Code,
  type Column,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  EmptyState,
  FormField,
  Heading,
  NativeSelect,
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
   - "Acts as": the highest role this connection's agent acts as, an editor unless the person
     chooses (their own role at most, never above). Raising it above the default ends the
     connection within 14 days, and an admin-capped agent can read email addresses, the audit log
     and sent mail, so the words say so beside the choice. It never lifts what is sensitive.
   - An agent starts read-only. Per connection, a switch per write the person could run and an
     agent may ever run (sensitive actions, ones that ask first and anything above an agent's
     role are not offered). A switch applies at once; the server checks it again on every call.
   - Waiting for you: changes an agent asked to make that ask first (`confirm` actions), each with
     the input as the audit row keeps it (secret fields hidden) and Approve or Deny. A yes lets that
     exact call run once within 24 hours. The link an agent is given ends in `#approval-<id>`.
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

const ROLE_LABEL: Record<Role, string> = { viewer: 'Viewer', editor: 'Editor', admin: 'Admin' };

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
  const approvals = useApiQuery(() => api.agentApprovals().then((r) => r.approvals), 'approvals');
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
            title="Waiting for you"
            description="Changes an agent asked to make that need your OK. Each one runs once, only as shown, and only within 24 hours."
          >
            <QueryView
              query={approvals}
              what="what your agents are waiting to do"
              loading={<SkeletonText lines={3} />}
              isEmpty={(a) => a.length === 0}
              empty={
                <EmptyState
                  size="sm"
                  icon="check"
                  title="Nothing is waiting for you"
                  description="When an agent asks to make a change that needs your OK, it shows here."
                />
              }
            >
              {(list) => (
                <Waiting
                  approvals={list}
                  onDecided={() => {
                    approvals.reload();
                    audit.reload();
                  }}
                />
              )}
            </QueryView>
          </Section>
        </Panel>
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
                      defaultCap={d.defaultRoleCap}
                      capOptions={d.roleCapOptions}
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

/* What an agent asked to do, as the audit row keeps it: a JSON object of the input with secret
   fields hidden, shown as a list. Anything else is shown as it is. */
function inputRows(summary: string): { term: string; detail: string }[] | null {
  try {
    const value: unknown = JSON.parse(summary);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const rows = Object.entries(value).map(([term, v]) => ({
      term,
      detail: typeof v === 'string' ? v : JSON.stringify(v),
    }));
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

function Waiting({ approvals, onDecided }: { approvals: AgentApproval[]; onDecided: () => void }) {
  // an agent's link ends in #approval-<id>: bring that request into view once the list is here
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.startsWith('#approval-')) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, []);
  return (
    <Stack gap={5}>
      {approvals.map((a) => (
        <Request key={a.id} approval={a} onDecided={onDecided} />
      ))}
    </Stack>
  );
}

function Request({ approval, onDecided }: { approval: AgentApproval; onDecided: () => void }) {
  // one phase, never several booleans
  const [phase, setPhase] = useState<'idle' | 'approving' | 'denying'>('idle');
  const rows = inputRows(approval.summary);
  async function decide(decision: 'approve' | 'deny') {
    setPhase(decision === 'approve' ? 'approving' : 'denying');
    try {
      await api.decideAgentApproval(approval.id, decision);
      toast.success(decision === 'approve' ? 'Approved: it can run once' : 'Denied', {
        description: approval.title,
      });
    } catch (err) {
      toast.error('Couldn’t save your answer', {
        description: err instanceof ApiError ? err.message : 'Try again in a moment.',
      });
    } finally {
      setPhase('idle');
      onDecided();
    }
  }
  return (
    <div id={`approval-${approval.id}`}>
      <Stack gap={3}>
        <Stack gap={1}>
          <Heading level={3} size={4}>
            {approval.title}
          </Heading>
          <Text size="small" tone="muted">
            Asked by {approval.connectionLabel} · answer by {formatDateTime(approval.expiresAt)}
          </Text>
        </Stack>
        {rows ? <DescriptionList columns={2} items={rows} /> : <Code>{approval.summary}</Code>}
        <Cluster gap={2}>
          <Button disabled={phase !== 'idle'} onClick={() => void decide('approve')}>
            Approve
          </Button>
          <Button variant="outline" disabled={phase !== 'idle'} onClick={() => void decide('deny')}>
            Deny
          </Button>
        </Cluster>
      </Stack>
    </div>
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

function Connection({
  connection,
  defaultCap,
  capOptions,
  onEnded,
}: {
  connection: AgentConnection;
  defaultCap: Role;
  capOptions: Role[];
  onEnded: () => void;
}) {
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
      <ActsAs
        connection={connection}
        defaultCap={defaultCap}
        options={capOptions}
        onChanged={onEnded}
      />
      <Writes
        key={connection.roleCap}
        connectionId={connection.id}
        name={connection.label}
        cap={connection.roleCap}
      />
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

/* The highest role this agent acts as. A native select; a change applies at once, and the page
   reloads so the end date and the list of writes follow it. */
function ActsAs({
  connection,
  defaultCap,
  options,
  onChanged,
}: {
  connection: AgentConnection;
  defaultCap: Role;
  options: Role[];
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const cap = connection.roleCap;
  // a cap the person's own role no longer reaches is still shown, so the select never lies
  const choices = options.includes(cap) ? options : [...options, cap];
  async function change(next: Role) {
    setSaving(true);
    try {
      // the default is stored as "no cap of its own", so it follows the app's default later
      await api.setAgentRoleCap(connection.id, next === defaultCap ? null : next);
      toast.success(`${connection.label} acts as ${ROLE_LABEL[next]}`);
    } catch (err) {
      toast.error('Couldn’t change that', {
        description: err instanceof ApiError ? err.message : 'Try again in a moment.',
      });
    } finally {
      setSaving(false);
      onChanged();
    }
  }
  return (
    <Stack gap={3}>
      <FormField
        label="Acts as"
        description={`Sensitive actions are never available to an agent. Raising it above ${ROLE_LABEL[defaultCap]} ends this connection within 14 days.`}
      >
        <NativeSelect
          value={cap}
          disabled={saving}
          onChange={(e) => void change(e.target.value as Role)}
        >
          {choices.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
              {r === defaultCap ? ' (default)' : ''}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      {cap === 'admin' && (
        <Notice tone="warning" title="This agent acts as an admin">
          As Admin it can read people’s email addresses, the audit log and sent mail.
        </Notice>
      )}
    </Stack>
  );
}

/* The writes this person could allow, each a switch that applies at once. */
function Writes({ connectionId, name, cap }: { connectionId: string; name: string; cap: Role }) {
  const query = useApiQuery(
    () => api.agentGrants(connectionId).then((r) => r.writes),
    `${connectionId}:${cap}`,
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
