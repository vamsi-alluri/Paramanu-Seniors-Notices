import type { ErrorEvent } from "@sentry/node";

// Faults only, to Sentry, under the same rule as the logs (docs/code-management-runbook.md
// section 7): the activation code, the ID token, the request body and error messages never leave
// the function. A database error's message can embed its path, which contains the code, so an
// event carries the error's class, its stack and the tags below, and nothing else.
//
// Not a public secret: the DSN is the same one the console and sender pages load in the browser.
const DSN = "https://79757daafaf89531e9563607e343e06c@o4512623658860544.ingest.us.sentry.io/4512623784820736";

// Long enough for one event to reach Sentry, short enough that a 500 or a retried event is not
// held up noticeably. A fault is already a slow path.
const FLUSH_MS = 2000;

// FCM and firebase-admin error codes ("messaging/unavailable", "database/permission-denied") are
// fixed vocabulary and say what went wrong when the message is gone. Anything not shaped like one
// is dropped, in case some library puts data there.
const ERROR_CODE = /^[a-z0-9_-]+\/[a-z0-9_-]+$/i;

// Deployed only: K_SERVICE is set by Cloud Run, which runs every gen2 function. The tests and the
// emulator never report.
const deployed = Boolean(process.env.K_SERVICE) && process.env.FUNCTIONS_EMULATOR !== "true";

/** Strips an event to what may leave the function. Exported for the test that pins it. */
export function scrub(event: ErrorEvent): ErrorEvent {
  for (const value of event.exception?.values ?? []) {
    delete value.value;
    for (const frame of value.stacktrace?.frames ?? []) {
      delete frame.vars;
      delete frame.pre_context;
      delete frame.context_line;
      delete frame.post_context;
    }
  }
  delete event.message;
  delete event.logentry;
  delete event.request;
  delete event.breadcrumbs;
  delete event.user;
  delete event.extra;
  return event;
}

// Loaded on the first fault, not at start: the SDK takes about 0.6s to load, which every cold
// start of /status would otherwise pay, and almost no instance ever has a fault to send.
let sdk: Promise<typeof import("@sentry/node")> | undefined;
function sentry(): Promise<typeof import("@sentry/node")> {
  sdk ??= import("@sentry/node").then((Sentry) => {
    Sentry.init({
      dsn: DSN,
      environment: "production",
      // No automatic integrations: the HTTP one records request bodies and headers, which carry
      // the code and the token, and the rest add nothing this function needs.
      defaultIntegrations: false,
      enableRuntimeChannelInjection: false,
      beforeSend: scrub,
    });
    return Sentry;
  });
  return sdk;
}

/**
 * Sends one fault to Sentry and waits for it to go: a gen2 instance loses its CPU once the
 * response is sent or the event handler returns, so an event left queued may never leave.
 * A no-op outside a deployed function. Never throws.
 */
export async function reportFault(e: unknown, tags: Record<string, string>): Promise<void> {
  if (!deployed) return;
  try {
    const Sentry = await sentry();
    const code = (e as { code?: unknown } | null)?.code;
    const errorCode = typeof code === "string" && ERROR_CODE.test(code) ? code : undefined;
    Sentry.captureException(e, { tags: errorCode ? { ...tags, errorCode } : tags });
    await Sentry.flush(FLUSH_MS);
  } catch {
    // Reporting must never turn a fault into a different one.
  }
}
