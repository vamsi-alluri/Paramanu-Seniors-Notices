import type { ErrorEvent } from "@sentry/node";
import { describe, expect, it } from "vitest";
import { scrub } from "../src/sentry";

const SECRET_CODE = "SECRET-CODE-123";
const SECRET_TOKEN = "secret.id.token";

// Everything the SDK could put on an event that might hold the code or the token, as it would
// arrive at beforeSend from a database fault inside /activate.
function faultEvent(): ErrorEvent {
  return {
    type: undefined,
    message: `failed at codes/${SECRET_CODE}`,
    logentry: { message: `failed at codes/${SECRET_CODE}` },
    exception: {
      values: [
        {
          type: "Error",
          value: `PERMISSION_DENIED at /codes/${SECRET_CODE}`,
          stacktrace: {
            frames: [
              {
                filename: "/workspace/lib/codes.js",
                function: "claim",
                lineno: 42,
                vars: { code: SECRET_CODE },
                pre_context: [`const code = "${SECRET_CODE}";`],
                context_line: `ref("codes/${SECRET_CODE}")`,
                post_context: [""],
              },
            ],
          },
        },
      ],
    },
    request: {
      headers: { authorization: `Bearer ${SECRET_TOKEN}` },
      data: JSON.stringify({ code: SECRET_CODE }),
    },
    breadcrumbs: [{ message: `GET codes/${SECRET_CODE}` }],
    user: { id: "uid-1" },
    extra: { code: SECRET_CODE },
    tags: { route: "activate" },
  };
}

describe("scrub", () => {
  it("leaves no trace of the code or the token anywhere on the event", () => {
    const sent = JSON.stringify(scrub(faultEvent()));
    expect(sent).not.toContain(SECRET_CODE);
    expect(sent).not.toContain(SECRET_TOKEN);
  });

  it("keeps the error class, the stack and the tags, which are what make the fault findable", () => {
    const event = scrub(faultEvent());
    const value = event.exception?.values?.[0];
    expect(value?.type).toBe("Error");
    expect(value?.value).toBeUndefined();
    expect(value?.stacktrace?.frames?.[0]).toEqual({ filename: "/workspace/lib/codes.js", function: "claim", lineno: 42 });
    expect(event.tags).toEqual({ route: "activate" });
  });
});
