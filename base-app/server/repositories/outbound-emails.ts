/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type EmailStatus,
  type OutboundEmailRecord,
  type OutboundEmailsRepository,
  outboundEmailsRepository,
} from '@apps/server/platform';
