# errors

Error groups, the alert rules and the alert outbox. Opt in: nothing here runs until an app builds a
store and passes it to its hooks. No dependencies. Nothing leaves the app's own database unless the
app gives `errorDelivery` an `AlertSink`.

Not yet an entry in `package.json` `exports` (the HTTP, jobs and template jobs add it); import by
path inside the package.

## Files

| File | What |
|---|---|
| `types.ts` | the contract: `CapturedError`, `ErrorGroup`, `ErrorRules`, `DeliveryRules`, `AlertSink`, `OutwardBatch`, `QuietHours`, `SampleSpan` |
| `fingerprint.ts` | `fingerprintOf` (version 1), `normaliseMessage` |
| `migrations.ts` | `ERROR_MIGRATIONS`, run as the `errors` namespace: `001_error_groups`, `002_error_alerts` (one table each: MySQL DDL cannot roll back) |
| `sql.ts` | `insertIgnoreSql` and small helpers |
| `store.ts` | `createErrorStore`: `record`, `capture` (queue), `list`, `get`, `setStatus`, `sweep`, `drain` |
| `delivery.ts` | `errorDelivery`: the `errors.deliver` job, `enqueueDelivery`, the daily `sweep` |
| `process.ts` | `watchProcess`: one JSON line for a crash |

May import `../db/*`, `../jobs/service.ts` (types and `defineJob`), `../log/logger.ts`, `../ids.ts`,
`../safe-code.ts` and `node:crypto`. It does not import `../trace`: `SampleSpan` is structural, so a tracer's finished
span is assignable to it.

## What is never stored

No error message, input, output, header, query string, address or person is in any column. A
group holds the route template or job kind, a safe error type (a name is used only when it is
identifier-shaped, a code only when it is code-shaped, `/^[A-Z0-9_]{2,40}$/`: `ada.smith` is dropped), up to five in-app frames (`function@path/relative/to/root.ts`, no line, no
`node_modules`, no `node:`, nothing outside the app root), counts, times, the release and the
latest trace, span and request ids. When an error has no in-app frame, its message is normalised
(digits, hex runs, UUIDs, emails, URLs and quoted strings replaced), hashed, and forgotten.

## Fingerprint, version 1

First match wins: an explicit key from code (`^[a-z0-9_.:-]{1,64}$`; it groups whatever type the
family throws); the **root cause** (`cause` up to 5 levels, an `AggregateError` to its first error;
the wrapper stays in `error_type` as `Wrapper>Root`, not in the hash); the top 3 in-app frames; the
type and normalised message. Hash: SHA-256 of `v1|source|location|errorType|basis`, first 32 hex.
A recipe change bumps `FINGERPRINT_VERSION` and makes new groups; old ones are never merged.

## The write (`record`)

One transaction, every read through `tx`:

1. `UPDATE` the group first. `rowsAffected` 1 means it exists (with MySQL's default
   `CLIENT_FOUND_ROWS` that counts matched rows, which is what is wanted). Keep `window_count`
   before `window_start_at` in the `SET`: MySQL applies assignments left to right.
2. If 0, `insertIgnoreSql` (MySQL `INSERT IGNORE`, the others `ON CONFLICT DO NOTHING`: all report
   0 for a duplicate, whatever the flags). 1 is reason `new`. 0 means another process won the
   insert: `UPDATE` again; if that is 0 too, log `errors.record_lost` and return no alert.
3. `resolved` seen again is `regressed`. 4. `open` with `window_count >= risingCount` is `rising`.
5. A reason other than `new` stands only if `last_alert_at` is older than `repeatMs` (4 h); a
   `muted` group never alerts. 6. An alert row (`pending`) and `onAlert(tx, alert)`, which an app
   uses for its in-app notification and `enqueueDelivery`; its throw rolls the record back.

**The ceiling.** `ErrorRules.maxOpenGroups` (default 200): when that many other groups are open,
a new fingerprint is counted into one fixed group (`OVERFLOW_FINGERPRINT`, location `other`, type
`Overflow`) instead of making a group, a notification and an alert of its own. The overflow group
alerts once as `new`, then by the usual rising and repeat rules. Resolving a group frees a place.

A deadlock the database ends (two first-time writers on MySQL) is run again, up to three times.

`capture` never throws and never blocks: the first occurrence of a fingerprint in a second is
written at once, later ones add to a count written by a one-second timer that exists only while
the queue is non-empty. At most 1,000 fingerprints; the rest are counted and logged as
`errors.dropped` once a minute while busy. `drain` (at most 2 s, never rejects) is for shutdown,
before the database closes.

## Delivery (`errors.deliver`)

`error_alerts` rows go `pending -> sending -> sent | failed | in_app`. `enqueueDelivery(tx, now)`
enqueues one job per `bucketMs` bucket (key `errors.deliver:b:<bucket start>`, `runAt` the bucket's
end), so every alert in a bucket goes out in one message, and the next bucket's job too, so an alert
that commits just after its own bucket's job read the table goes out one bucket later instead of at
the next alert. The bucket is the later of the alert's clock and the wall clock. The daily
`errors.sweep` also queues a delivery when a row is left pending past its time. The job:

0. a `sending` row past `leaseMs` becomes `failed` (it may have been sent; never resent);
1. no enabled sink: due rows go `in_app` (the in-app notification was the delivery; never counted);
2. quiet hours: due rows move to their end, with a job `errors.deliver:q:<end>`;
3. paused (the newest `pauseAfterFailures` batches all failed, the newest younger than `pauseMs`):
   rows go `in_app`; after `pauseMs` one probe batch is allowed;
4. the daily cap, in **messages** (`COUNT(DISTINCT batch_id)` claimed since local midnight in the
   quiet-hours zone, UTC with none, `sending` batches included): the rest move to tomorrow with
   `errors.deliver:d:<day>`;
5. claim: `UPDATE ... WHERE id IN (...) AND status = 'pending'`, committed; then the cap is counted
   again over the *other* batches, and a run that finds it used gives its rows back (`pending`,
   `batch_id` cleared, the attempt not counted), so two runs that overlap never send more than the
   cap (the later claim always sees the earlier one); then read back by `batch_id`, so a second
   runner owns nothing it did not claim. A failure before the send gives the rows back too;
6. send once per sink, each raced against 15 s. Any failure or timeout fails the batch, with **no
   retry**: an uncertain send must not be repeated;
7. a failure that starts a run of `pauseAfterFailures` failed batches calls `onPaused` in the same
   transaction, once per pause, not once per failure;
8. more due: enqueue again, keyed `errors.deliver:f:<batch id>`.

A thrown database error retries the job (3 attempts): rows already `sending` are not pending, so a
retry cannot send them again. Delivery has no timer of its own beyond the 15 s race; a future
`runAt` is held by the jobs runner. It never captures its own errors.

## Checks

`fingerprint`, `rules`, `store` (queue, fake timers), `delivery` and `process` tests run on SQLite
with a memory clock. `store.integration` and `delivery.integration` run on every database the
environment provides, with the drivers' default flags (`npm run test:db` in `base-app`).
