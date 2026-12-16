import { useState } from 'react';
import { ApiError, api, useApiQuery } from '~/core/api';
import { useAuth } from '~/core/auth';
import { Link, leaveApp, useSearch } from '~/core/router';
import {
  Badge,
  Button,
  buttonAttrs,
  Cluster,
  DescriptionList,
  FormField,
  Input,
  Notice,
  Page,
  Panel,
  QueryView,
  Section,
  SkeletonText,
  Stack,
  Text,
} from '~/core/ui';

/* `/connect/agent?req=…`: where a person says yes or no to an agent (Claude Code, any MCP client)
   that asked to sign in as them. The agent's sign-in (`/oauth/authorize`) sends the browser here
   with a one-time request id; signed-out visitors meet the sign-in page at this address and come
   back to it.

   It shows what the person must know to decide: the client's name AND the hosts of its id and of
   where it will send the browser back (any client can call itself "Claude Code"), "runs on this
   computer" when that host is the person's own machine, who they are signed in as, and that the
   agent starts read-only. Yes sends the browser to the address the server returns (the agent's
   callback, with a one-time code); no sends it back with an error. The request belongs to the
   first person who opens it, so the server answers anyone else as it answers an unknown request. */
type Phase = 'ready' | 'approving' | 'denying' | 'approved' | 'denied';

function reqOf(search: string): string {
  return new URLSearchParams(search).get('req')?.trim() ?? '';
}

export default function ConnectAgentPage() {
  const req = reqOf(useSearch());
  return (
    <Page
      title="Connect an agent"
      description="An app on your computer, or a service, asks to use this workspace as you."
    >
      {req === '' ? <Gone /> : <Request req={req} />}
    </Page>
  );
}

function Gone({ off = false }: { off?: boolean }) {
  return (
    <Panel>
      <Stack gap={4}>
        <Notice
          tone={off ? 'info' : 'warning'}
          title={off ? 'Agent access is off' : 'This request has ended'}
        >
          {off
            ? 'An admin has not turned agent access on for this workspace, so nothing can connect. Ask an admin to turn it on, then start again from the agent.'
            : 'The link is incomplete, was already used, or took longer than ten minutes. Nothing was connected. Start again from the agent you were connecting.'}
        </Notice>
        <Cluster>
          <Link to="/account/agents" {...buttonAttrs('outline', 'md')}>
            Agent access
          </Link>
        </Cluster>
      </Stack>
    </Panel>
  );
}

function Request({ req }: { req: string }) {
  const query = useApiQuery(() => api.agentRequest(req).then((r) => r.request), req);
  if (query.status === 'error') {
    if (query.error instanceof ApiError && query.error.code === 'agents_disabled') {
      return <Gone off />;
    }
    if (query.error instanceof ApiError && query.error.status === 404) return <Gone />;
  }
  return (
    <QueryView query={query} what="the request" loading={<SkeletonText lines={6} />}>
      {(request) => <Decision key={request.requestId} request={request} />}
    </QueryView>
  );
}

function Decision({
  request,
}: {
  request: {
    requestId: string;
    clientName: string;
    clientHost: string;
    redirectHost: string;
    loopback: boolean;
    defaultLabel: string;
  };
}) {
  const { user } = useAuth();
  const [phase, setPhase] = useState<Phase>('ready');
  const [label, setLabel] = useState(request.defaultLabel);
  const [error, setError] = useState<string | null>(null);

  async function answer(approve: boolean) {
    if (phase !== 'ready') return;
    setPhase(approve ? 'approving' : 'denying');
    setError(null);
    try {
      const res = approve
        ? await api.approveAgentRequest(request.requestId, { label: label.trim() })
        : await api.denyAgentRequest(request.requestId);
      setPhase(approve ? 'approved' : 'denied');
      // the agent's own callback, with its one-time code (or the refusal): a full navigation
      leaveApp(res.redirectTo);
    } catch (err) {
      setPhase('ready');
      setError(
        err instanceof ApiError && err.status === 404
          ? 'This request has ended. Start again from the agent.'
          : err instanceof Error
            ? err.message
            : 'Could not send your answer. Try again.',
      );
    }
  }

  return (
    <Panel>
      <Section
        title={`Allow ${request.clientName} to use this workspace as you?`}
        description="It will see what you can see and, once you allow it, do what you can do. You stay in control."
      >
        <Stack gap={5}>
          {error && <Notice tone="danger">{error}</Notice>}
          <DescriptionList
            items={[
              { term: 'Name it gives itself', detail: request.clientName },
              { term: 'Its address', detail: request.clientHost },
              {
                term: 'It will send you back to',
                detail: (
                  <Cluster gap={2}>
                    <span>{request.redirectHost}</span>
                    {request.loopback && <Badge variant="info">Runs on this computer</Badge>}
                  </Cluster>
                ),
              },
              { term: 'Signed in as', detail: user ? `${user.name} (${user.email})` : '' },
              {
                term: 'Access',
                detail: 'Read-only. You can allow changes per action later in Agent access.',
              },
            ]}
          />
          <Text size="small" tone="muted">
            Anyone can call their agent “Claude Code”: check the address above is one you expect.
            Approve only if you started this yourself.
          </Text>
          <FormField
            label="Name this connection"
            description="Shown in Agent access, so you can tell connections apart."
          >
            <Input
              name="label"
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </FormField>
          <Cluster>
            <Button
              variant="primary"
              loading={phase === 'approving' || phase === 'approved'}
              disabled={phase !== 'ready'}
              onClick={() => void answer(true)}
            >
              {phase === 'approved' ? 'Approved' : 'Approve'}
            </Button>
            <Button
              variant="outline"
              loading={phase === 'denying' || phase === 'denied'}
              disabled={phase !== 'ready'}
              onClick={() => void answer(false)}
            >
              {phase === 'denied' ? 'Denied' : 'Deny'}
            </Button>
          </Cluster>
        </Stack>
      </Section>
    </Panel>
  );
}
