import { describe, expect, it } from "vitest";
import { parseReplyOutput } from "@/tenant-agent/reply-tool";

const claim = { checkIn: "2027-02-03", checkOut: "2027-02-06", claim: "not_available" };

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

  it("rejects a missing availability_claims", () => {
    expect(parseReplyOutput({ reply: "Check-in is at 15:00." })).toBeNull();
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

  it("rejects more than 5 claims", () => {
    expect(
      parseReplyOutput({ reply: "Taken.", availability_claims: Array(6).fill(claim) }),
    ).toBeNull();
  });

  it("rejects a value that is not an object", () => {
    expect(parseReplyOutput("Taken.")).toBeNull();
  });
});
