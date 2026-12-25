/* @glassyard/server/outbox: the mail outbox and its templates (docs/SERVER-PLATFORM.md job J4).
   `createOutbox` queues a row and a `send_email` job in the caller's transaction; the job sends
   it. Development (log transport) bodies are masked before they are stored, and the working
   link of an invite or reset email can be kept in process memory (`devMailLinks`). The colours of
   the HTML body are the app's: pass `palette`. */

export {
  EMAIL_TEMPLATES,
  type EmailPalette,
  type EmailTemplate,
  esc,
  type RenderContext,
  type RenderedEmail,
  renderEmail,
} from './mail-templates.ts';
export {
  createOutbox,
  type EmailDetail,
  type EmailMessage,
  type EmailSummary,
  MASKED_TOKEN,
  maskTokenLinks,
  type Outbox,
  type OutboxDeps,
  OutboxError,
  type OutboxJobDefinition,
  type OutboxJobs,
  type OutboxService,
  SEND_EMAIL_KIND,
} from './outbox.ts';
