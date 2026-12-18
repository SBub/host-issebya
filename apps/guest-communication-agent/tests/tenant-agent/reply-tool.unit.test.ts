import { describe, expect, it } from "vitest";
import { parseReplyOutput, sendReplyTool, tooManyClaimsCount } from "@/tenant-agent/reply-tool";

const claim = { checkIn: "2027-02-03", checkOut: "2027-02-06", claim: "not_available" };

describe("sendReplyTool", () => {
  it("asks for every stated stay, checked or not (issue #215)", () => {
    expect(sendReplyTool.description).toContain(
      "List EVERY stay the reply says is free or taken, including dates you suggest and dates you did not check. The server checks each one.",
    );
    expect(sendReplyTool.description).not.toContain("passed to check_availability");
  });

  it("offers cannot_check for a stay the calendar cannot check (issue #230)", () => {
    expect(sendReplyTool.description).toContain("`cannot_check`");
  });
});

describe("parseReplyOutput", () => {
  it("parses a valid object and maps its claims", () => {
    expect(
      parseReplyOutput({ reply: " Sorry, those dates are taken. ", availability_claims: [claim] }),
    ).toEqual({ reply: "Sorry, those dates are taken.", claims: [claim] });
  });

  it("accepts an empty claims list", () => {
    expect(parseReplyOutput({ reply: "Check-in is at 15:00.", availability_claims: [] })).toEqual({
      reply: "Check-in is at 15:00.",
      claims: [],
    });
  });

  it("reads a missing availability_claims as an empty list", () => {
    expect(parseReplyOutput({ reply: "Check-in is at 15:00." })).toEqual({
      reply: "Check-in is at 15:00.",
      claims: [],
    });
  });

  it("rejects a claims list of the wrong type", () => {
    expect(parseReplyOutput({ reply: "Taken.", availability_claims: "none" })).toBeNull();
    expect(parseReplyOutput(null)).toBeNull();
  });

  it("rejects an empty reply", () => {
    expect(parseReplyOutput({ reply: "   ", availability_claims: [] })).toBeNull();
  });

  it("rejects an unknown claim value", () => {
    expect(
      parseReplyOutput({ reply: "Free!", availability_claims: [{ ...claim, claim: "free" }] }),
    ).toBeNull();
  });

  it("rejects a date that is not YYYY-MM-DD", () => {
    expect(
      parseReplyOutput({
        reply: "Taken.",
        availability_claims: [{ ...claim, checkIn: "3 February 2027" }],
      }),
    ).toBeNull();
  });

  function distinctClaims(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      checkIn: `2027-03-${String(index + 1).padStart(2, "0")}`,
      checkOut: `2027-03-${String(index + 2).padStart(2, "0")}`,
      claim: "not_available" as const,
    }));
  }

  it("accepts 10 claims", () => {
    const claims = distinctClaims(10);
    expect(parseReplyOutput({ reply: "Taken.", availability_claims: claims })?.claims).toEqual(
      claims,
    );
  });

  it("rejects 11 claims (issue #230)", () => {
    expect(
      parseReplyOutput({ reply: "Taken.", availability_claims: distinctClaims(11) }),
    ).toBeNull();
  });

  it("counts the claims of an otherwise valid reply with more than 10 (issue #233)", () => {
    expect(tooManyClaimsCount({ reply: "Taken.", availability_claims: distinctClaims(11) })).toBe(
      11,
    );
    expect(
      tooManyClaimsCount({ reply: "Taken.", availability_claims: distinctClaims(10) }),
    ).toBeNull();
    expect(tooManyClaimsCount({ reply: "", availability_claims: distinctClaims(11) })).toBeNull();
  });

  it("accepts a cannot_check claim (issue #230)", () => {
    const cannot = { ...claim, claim: "cannot_check" };
    expect(parseReplyOutput({ reply: "Too far ahead.", availability_claims: [cannot] })).toEqual({
      reply: "Too far ahead.",
      claims: [cannot],
    });
  });

  it("rejects a value that is not an object", () => {
    expect(parseReplyOutput("Taken.")).toBeNull();
  });
});
