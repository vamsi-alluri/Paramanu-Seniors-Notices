# Sentry error reporting

One Sentry project receives errors from three places: the console page, the sender page, and the
Cloud Functions. All three use the same DSN:

```
https://79757daafaf89531e9563607e343e06c@o4512623658860544.ingest.us.sentry.io/4512623784820736
```

The DSN is public by design. It is served to every browser that opens the console or sender page,
so it is not a secret and is kept in the code.

## Apps Script pages (console and sender)

The loader script is the first tag in `<head>`, after `<base target="_top">`, in both
`docs/apps-script/console/Index.html` and `docs/apps-script/sender/Index.html`:

```html
<script src="https://js.sentry-cdn.com/79757daafaf89531e9563607e343e06c.min.js" crossorigin="anonymous"></script>
```

It sits ahead of the page styles and scripts so it catches errors that happen while the page loads.
It is configured from Sentry's loader settings, not in this repo. The bundle it loads includes
tracing and Session Replay.

What it does **not** cover:

- **Server-side `.gs` code.** Errors in `Code.gs`, `Poller.gs` and `TestSends.gs`, the 4-hourly
  poller trigger included, never reach Sentry, because only the page in the browser loads the
  script. Reporting them would mean calling Sentry's API through `UrlFetchApp`, which uses the
  account-wide 20k/day quota that ran out in 2026-09.

**Session Replay:** the console shows codes and holder details. Sentry hides all page text in
replays by default; keep it that way in the loader settings.

**Deploying:** pushing to the repo deploys nothing. Each page change has to be pasted into its Apps
Script project and redeployed. To check it there, open a page and run
`throw new Error('sentry test')` in the browser console.

## Cloud Functions

`functions/src/sentry.ts` reports faults:

- every 500 from `codeManagement` (`/status`, `/activate`), tagged `route`
- every error thrown by the `codeControl`, `bannerControl` and `configStale` triggers, tagged
  `trigger` and `eventId`, then thrown again so the retry still happens

Each event carries the error type, its stack trace, those tags, and an `errorCode` tag when the error
has a Firebase-style code (`database/permission-denied`, `messaging/unavailable`).

### What never leaves the function

The same rule as the logs (`docs/code-management-runbook.md` section 7): the activation code, the
ID token, the request body and error messages. A database error's message can include its path,
which contains the code.

- `defaultIntegrations: false`. The SDK's HTTP integration would record request bodies and
  headers, which carry the code and the token.
- `beforeSend: scrub` removes the exception message, stack-frame variables and source lines, the
  request, breadcrumbs, user and extra data.
- `functions/test/sentry.test.ts` sends a fake event full of a code and a token through `scrub` and
  checks that neither comes out.

### Why it is built this way

- **Loaded on the first fault, not at start.** `@sentry/node` takes about 0.6s to load (measured
  locally, against about 1.4s for Firebase itself). Loading it at start would slow every cold start
  of `/status`. Almost no instance ever has a fault to send.
- **Sends before answering.** A gen2 instance loses its CPU once the response is sent or the
  trigger returns, so an event left queued may never leave. A failed request waits up to 2s for
  the report to go before the 500 goes out.
- **Deployed only.** It reports only when `K_SERVICE` is set (Cloud Run) and the emulator is not
  running, so tests and the emulator never send anything.
- **Reporting never throws.** A failure to report is swallowed, so it cannot replace the original
  fault.

### Not what pages

The Cloud Monitoring alert in runbook section 7 still decides when someone is paged. Sentry is for
reading the stack afterwards.

**Deploying:** `firebase deploy --only functions`. Nothing reaches Sentry until then.

## Verified (2026-12-18)

- All 113 functions tests pass, the emulator suite included.
- A real event sent from a local machine got a 200 from Sentry's ingest, with no error message on
  it. That check left 4 events tagged `route:local-check` in the project, two of them named
  "warmup".
- The Apps Script pages have not been checked in a browser yet.
