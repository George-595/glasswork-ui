import type {
  AcceptInviteBody,
  AcceptInviteResponse,
  AccountResponse,
  AccountSessionsResponse,
  ActionRunResponse,
  ActionsResponse,
  ActivityResponse,
  AgentApprovalsResponse,
  AgentAuditResponse,
  AgentAvailabilityResponse,
  AgentConnectionsResponse,
  AgentConversationResponse,
  AgentConversationsResponse,
  AgentEventDone,
  AgentGrantChangeResponse,
  AgentGrantsResponse,
  AgentRedirectResponse,
  AgentRequestResponse,
  AgentRoleCapResponse,
  AgentRunBody,
  ApproveAgentRequestBody,
  AuditLogResponse,
  AvatarResponse,
  BroadcastNotificationBody,
  BroadcastNotificationResponse,
  CategoriesResponse,
  ChangePasswordBody,
  ChangePasswordResponse,
  DbPingResponse,
  DecideAgentApprovalResponse,
  EmailResponse,
  EmailsResponse,
  ErrorDetailResponse,
  ErrorStatus,
  ErrorsResponse,
  ForgotPasswordBody,
  ForgotPasswordResponse,
  HealthResponse,
  InviteInfoResponse,
  InviteUserBody,
  InviteUserResponse,
  JobStatus,
  JobsResponse,
  KpisResponse,
  LlmCompleteBody,
  LlmCompleteResponse,
  LlmStreamDone,
  LoginBody,
  LoginResponse,
  LogoutResponse,
  MarkAllReadResponse,
  MarkReadResponse,
  MeResponse,
  NotificationPreferencesResponse,
  NotificationsResponse,
  ResendInviteResponse,
  ResetPasswordBody,
  ResetPasswordResponse,
  RetryJobResponse,
  RevenueResponse,
  RevokeAgentConnectionResponse,
  RevokeOtherSessionsResponse,
  RevokeSessionResponse,
  Role,
  SetErrorStatusResponse,
  SettingsResponse,
  SignupsResponse,
  SpendByStatusResponse,
  TestNotificationResponse,
  TransactionDetailResponse,
  TransactionsPageResponse,
  TransactionsQuery,
  TransactionsResponse,
  UnreadCountResponse,
  UpdateAccountBody,
  UpdateAccountResponse,
  UpdateNotificationPreferencesBody,
  UpdateSettingsBody,
  UpdateSettingsResponse,
  UpdateUserBody,
  UpdateUserResponse,
  UsersResponse,
  ViewAsResponse,
  ViewsResponse,
} from '../../../shared/api';
import type { ActionInput, ActionName, ActionOutput } from '../../../shared/contract.gen';
import { actionPath, actions } from './actions';
import type { AgentStreamHandlers, LlmStreamHandlers } from './stream';

export type { AgentStreamHandlers, LlmStreamHandlers };

import { ApiError, apiGet, apiPost } from './client';

/** The streaming calls, loaded on first use (reading SSE is not needed to draw the first page). */
async function loadStream(signal?: AbortSignal): Promise<typeof import('./stream')> {
  try {
    return await import('./stream');
  } catch {
    if (signal?.aborted) throw new DOMException('The request was stopped.', 'AbortError');
    throw new ApiError(0, 'network', 'The API could not be reached. Check the connection.');
  }
}

/** One typed action call: the name fixes the input and the reply (shared/contract.gen.ts). */
function call<N extends ActionName>(name: N, input: ActionInput<N>): Promise<ActionOutput<N>> {
  return actions.call(name, input);
}

/* The typed call of every action, and the URL of every GET (docs/CONTRACT.md 2c). Both come from
   the generated route table, so a path is written once, in the action, and cannot drift. */
function apiPath<N extends ActionName>(name: N, input: ActionInput<N>): `/${string}` {
  return actionPath(name, input);
}

/* A table-mode query as the action's input. Always names `page`, because any parameter is what
   switches the server to table mode; an empty filter is left out. */
const some = (v?: readonly string[]) => (v?.length ? [...v] : undefined);
function tableInput(params: TransactionsQuery): ActionInput<'list_transactions'> {
  return {
    page: params.page ?? 1,
    pageSize: params.pageSize,
    sort: some(params.sort),
    q: params.q || undefined,
    status: some(params.status),
    category: some(params.category),
    from: params.from || undefined,
    before: params.before || undefined,
  };
}

/** The path of each GET a server render can answer ahead of the browser (a route's `prefetch`,
    app/routes.ts), relative to the API base, built by `actions.path` from the action's route.
    The `api` functions below and the pages' cache keys (`fromServer(apiPaths.kpis(30), …)`) both
    come from here, so they cannot drift apart. `me` is sign-in, not an action. */
export const apiPaths = {
  me: '/auth/me',
  settings: apiPath('get_settings', {}),
  transactions: apiPath('list_transactions', {}),
  transactionsPage: (params: TransactionsQuery = {}): `/${string}` =>
    apiPath('list_transactions', tableInput(params)),
  activity: apiPath('get_activity', {}),
  kpis: (days?: 7 | 30 | 90): `/${string}` => apiPath('get_kpis', { days }),
  revenue: (days: 7 | 30 | 60 | 90 = 90, compare = false): `/${string}` =>
    apiPath('get_revenue', { days, compare: compare || undefined }),
  categories: apiPath('get_category_totals', {}),
} as const;

/* One function per server route. Every action goes through `call`; what is left (sign-in, the
   health checks, the generic action door and the streams) is not an action and uses `client.ts`
   directly. The auth level of each route is listed in shared/api.ts. */
export const api = {
  health: (): Promise<HealthResponse> => apiGet('/health'),
  dbPing: (): Promise<DbPingResponse> => apiGet('/db/ping'),

  me: (): Promise<MeResponse> => apiGet(apiPaths.me),
  login: (body: LoginBody): Promise<LoginResponse> => apiPost('/auth/login', body),
  logout: (): Promise<LogoutResponse> => apiPost('/auth/logout', {}),
  /** View the app as a role below the real one, or with null go back (signed-in users). */
  viewAs: (role: Role | null): Promise<ViewAsResponse> => apiPost('/auth/view-as', { role }),
  /** Who an invitation is for (public). 400 invalid_token for any bad, used or expired link. */
  inviteInfo: (token: string): Promise<InviteInfoResponse> =>
    apiGet(`/auth/invite/${encodeURIComponent(token)}`),
  /** Sets name and password, activates the account and signs in (public). */
  acceptInvite: (body: AcceptInviteBody): Promise<AcceptInviteResponse> =>
    apiPost('/auth/accept-invite', body),
  /** Always succeeds (202) whether or not the address has an account (public). */
  forgotPassword: (body: ForgotPasswordBody): Promise<ForgotPasswordResponse> =>
    apiPost('/auth/forgot-password', body),
  /** Sets a new password from an emailed link and signs in (public). */
  resetPassword: (body: ResetPasswordBody): Promise<ResetPasswordResponse> =>
    apiPost('/auth/reset-password', body),

  account: (): Promise<AccountResponse> => call('get_account', {}),
  updateAccount: (body: UpdateAccountBody): Promise<UpdateAccountResponse> =>
    call('update_profile', body),
  changePassword: (body: ChangePasswordBody): Promise<ChangePasswordResponse> =>
    call('change_password', body),
  accountSessions: (): Promise<AccountSessionsResponse> => call('list_sessions', {}),
  revokeSession: (id: string): Promise<RevokeSessionResponse> => call('revoke_session', { id }),
  revokeOtherSessions: (): Promise<RevokeOtherSessionsResponse> =>
    call('revoke_other_sessions', {}),
  /** Sends the image as the raw request body; the server checks the bytes. */
  uploadAvatar: (file: File): Promise<AvatarResponse> => call('set_avatar', { file }),
  removeAvatar: (): Promise<AvatarResponse> => call('remove_avatar', {}),

  /** With no query the server answers the plain list: the other branch of the action's reply
      is the page, which only a table parameter asks for. */
  transactions: (): Promise<TransactionsResponse> =>
    call('list_transactions', {}) as Promise<TransactionsResponse>,
  /** Table mode: one filtered, sorted page with facet counts. */
  transactionsPage: (params: TransactionsQuery = {}): Promise<TransactionsPageResponse> =>
    call('list_transactions', tableInput(params)) as Promise<TransactionsPageResponse>,
  transaction: (id: string): Promise<TransactionDetailResponse> =>
    call('get_transaction_detail', { id }),
  activity: (): Promise<ActivityResponse> => call('get_activity', {}),
  /** With `days`, every figure is measured over that range against the one before it. */
  kpis: (days?: 7 | 30 | 90): Promise<KpisResponse> => call('get_kpis', { days }),
  /** `compare` adds `previousRevenue`: the same number of days just before. */
  revenue: (days: 7 | 30 | 60 | 90 = 90, compare = false): Promise<RevenueResponse> =>
    call('get_revenue', { days, compare: compare || undefined }),
  categories: (): Promise<CategoriesResponse> => call('get_category_totals', {}),
  signups: (): Promise<SignupsResponse> => call('get_signups', {}),
  spendByStatus: (): Promise<SpendByStatusResponse> => call('get_spend_by_status', {}),

  users: (): Promise<UsersResponse> => call('list_users', {}),
  inviteUser: (body: InviteUserBody): Promise<InviteUserResponse> => call('invite_user', body),
  updateUser: (id: string, body: UpdateUserBody): Promise<UpdateUserResponse> =>
    call('update_user', { userId: id, ...body }),
  resendInvite: (id: string): Promise<ResendInviteResponse> =>
    call('resend_invite', { userId: id }),
  auditLog: (): Promise<AuditLogResponse> => call('get_audit_log', {}),

  /** The settings this viewer may see (public ones, plus admin-only for an admin). */
  settings: (): Promise<SettingsResponse> => call('get_settings', {}),
  /** Admin: change some settings. 400 invalid_setting names the key in the message. */
  updateSettings: (body: UpdateSettingsBody): Promise<UpdateSettingsResponse> =>
    call('update_settings', body),

  /** Admin: the outbox, newest first. */
  emails: (page = 1, pageSize = 25): Promise<EmailsResponse> =>
    call('list_emails', { page, pageSize }),
  email: (id: string): Promise<EmailResponse> => call('get_email', { id }),
  /** Admin: the job queue, newest first, optionally one status. */
  jobs: (
    params: { status?: JobStatus; page?: number; pageSize?: number } = {},
  ): Promise<JobsResponse> =>
    call('list_jobs', {
      status: params.status || undefined,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 25,
    }),
  retryJob: (id: string): Promise<RetryJobResponse> => call('retry_job', { id }),
  /** Admin: the error groups, newest first, one status at a time. */
  errors: (params: { status?: ErrorStatus; limit?: number } = {}): Promise<ErrorsResponse> =>
    call('list_errors', { status: params.status, limit: params.limit }),
  /** Admin: one group with its sample spans and alerts. `fingerprint` is the full 32 hex. */
  errorGroup: (fingerprint: string): Promise<ErrorDetailResponse> =>
    call('get_error', { fingerprint }),
  /** Admin: change a group's status; `changed` is false when `from` is no longer its status. */
  setErrorStatus: (
    fingerprint: string,
    from: ErrorStatus,
    to: ErrorStatus,
  ): Promise<SetErrorStatusResponse> => call('set_error_status', { fingerprint, from, to }),
  /** The caller's notifications, newest first. `cursor` is the previous page's `nextCursor`. */
  notifications: (
    query: { cursor?: string | null; unreadOnly?: boolean; limit?: number } = {},
  ): Promise<NotificationsResponse> =>
    call('list_notifications', {
      cursor: query.cursor || undefined,
      unread: query.unreadOnly || undefined,
      limit: query.limit,
    }),
  unreadCount: (): Promise<UnreadCountResponse> => call('get_unread_count', {}),
  markNotificationRead: (id: string): Promise<MarkReadResponse> =>
    call('mark_notification_read', { id }),
  markAllNotificationsRead: (): Promise<MarkAllReadResponse> =>
    call('mark_all_notifications_read', {}),
  notificationPreferences: (): Promise<NotificationPreferencesResponse> =>
    call('get_notification_preferences', {}),
  saveNotificationPreferences: (
    body: UpdateNotificationPreferencesBody,
  ): Promise<NotificationPreferencesResponse> => call('update_notification_preferences', body),
  /** Admin: a test notification to yourself. */
  sendTestNotification: (): Promise<TestNotificationResponse> => call('send_test_notification', {}),
  /** Admin: a system notification to every active user. */
  broadcastNotification: (
    body: BroadcastNotificationBody,
  ): Promise<BroadcastNotificationResponse> => call('broadcast_notification', body),

  /** Agent access (docs/AGENT-ACCESS.md). The consent page: what an agent asks for, then yes or no. */
  agentRequest: (requestId: string): Promise<AgentRequestResponse> =>
    call('read_agent_request', { requestId }),
  approveAgentRequest: (
    requestId: string,
    body: ApproveAgentRequestBody = {},
  ): Promise<AgentRedirectResponse> => call('approve_agent_request', { requestId, ...body }),
  denyAgentRequest: (requestId: string): Promise<AgentRedirectResponse> =>
    call('deny_agent_request', { requestId }),
  /** The caller's connected agents, and whether agent access is on. */
  agentConnections: (): Promise<AgentConnectionsResponse> => call('list_agent_connections', {}),
  revokeAgentConnection: (id: string): Promise<RevokeAgentConnectionResponse> =>
    call('revoke_agent_connection', { connectionId: id }),
  /** The writes an agent could be allowed for this connection, each with whether it is. */
  agentGrants: (connectionId: string): Promise<AgentGrantsResponse> =>
    call('list_agent_grants', { connectionId }),
  grantAgentWrite: (connectionId: string, action: string): Promise<AgentGrantChangeResponse> =>
    call('grant_agent_write', { connectionId, action }),
  revokeAgentWrite: (connectionId: string, action: string): Promise<AgentGrantChangeResponse> =>
    call('revoke_agent_write', { connectionId, action }),
  /** Sets the highest role one connection's agent acts as: the person's own role or lower, or
      null for the default. Above the default, the connection ends within 14 days. */
  setAgentRoleCap: (connectionId: string, roleCap: Role | null): Promise<AgentRoleCapResponse> =>
    call('set_agent_role_cap', { connectionId, roleCap }),
  agentAudit: (): Promise<AgentAuditResponse> => call('list_agent_audit', {}),
  /** What the caller's agents wait to run, oldest first. */
  agentApprovals: (): Promise<AgentApprovalsResponse> => call('list_agent_approvals', {}),
  decideAgentApproval: (
    approvalId: string,
    decision: 'approve' | 'deny',
  ): Promise<DecideAgentApprovalResponse> =>
    call('decide_agent_approval', { approvalId, decision }),

  /** `signal` lets the caller stop a reply it no longer wants (the server then drops the paid call). */
  llmComplete: (
    body: LlmCompleteBody,
    init?: { signal?: AbortSignal },
  ): Promise<LlmCompleteResponse> => apiPost('/llm/complete', body, init),
  /** The same call answered as it is written: `onDelta` gets each piece of text, the promise
      resolves with the closing `done` event. A failure is an ApiError (`error` events carry the
      server's code, e.g. llm_not_configured). Aborting `signal` rejects with the abort error. */
  llmStream: (body: LlmCompleteBody, handlers: LlmStreamHandlers): Promise<LlmStreamDone> =>
    loadStream(handlers.signal).then((m) => m.streamLlm(body, handlers)),

  /** One assistant run (a message, or the answer to an approval). The handlers get the chat,
      the reply text, tool chips and approval cards as they happen; the promise resolves with
      `done` (whose `pending` says it stopped for an approval). Failures as llmStream. */
  agentStream: (body: AgentRunBody, handlers: AgentStreamHandlers): Promise<AgentEventDone> =>
    loadStream(handlers.signal).then((m) => m.streamAgent(body, handlers)),
  /** Whether the assistant can answer the caller (a model key, and not switched off for a demo). */
  agentAvailability: (): Promise<AgentAvailabilityResponse> => apiGet('/agent/availability'),
  /** The caller's saved chats, newest first. */
  conversations: (): Promise<AgentConversationsResponse> => call('list_conversations', {}),
  conversation: (id: string): Promise<AgentConversationResponse> =>
    call('get_conversation', { id }),
  renameConversation: (id: string, title: string): Promise<ActionOutput<'rename_conversation'>> =>
    call('rename_conversation', { id, title }),
  deleteConversation: (id: string): Promise<ActionOutput<'delete_conversation'>> =>
    call('delete_conversation', { id }),
  /** The actions the caller may run (the assistant gets the same list as tools). */
  actions: (): Promise<ActionsResponse> => apiGet('/actions'),
  /** Runs one action as the caller through the generic door (the name is only known at run
      time, so it is not a typed call); the server checks the role and the input. */
  runAction: (name: string, input: unknown): Promise<ActionRunResponse> =>
    apiPost(`/actions/${encodeURIComponent(name)}`, { input }),
  /** The caller's saved views, each drawn fresh from the database. */
  views: (): Promise<ViewsResponse> => call('list_views', {}),
};
