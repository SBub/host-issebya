import { describe, expect, it } from "vitest";
import { parseReplyOutput, sendReplyTool } from "@/tenant-agent/reply-tool";

const claim = { checkIn: "2027-02-03", checkOut: "2027-02-06", claim: "not_available" };

describe("sendReplyTool", () => {
  it("asks for every stated stay, checked or not (issue #215)", () => {
    expect(sendReplyTool.description).toContain(
      "List EVERY stay the reply says is free or taken, including dates you suggest and dates you did not check. The server checks each one.",
    );
    expect(sendReplyTool.description).not.toContain("passed to check_availability");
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

  it("rejects more than 5 claims", () => {
    expect(
      parseReplyOutput({ reply: "Taken.", availability_claims: Array(6).fill(claim) }),
    ).toBeNull();
  });

  it("rejects a value that is not an object", () => {
    expect(parseReplyOutput("Taken.")).toBeNull();
  });
});
