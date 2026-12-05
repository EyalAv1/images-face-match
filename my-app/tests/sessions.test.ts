import { describe, expect, it } from "vitest";
import { createSession, getSession, resolveSelection } from "@/lib/sessions";

describe("sessions", () => {
  it("only resolves photos inside the guest's own match", () => {
    const { id, session } = createSession(["a", "b", "c"]);
    expect(getSession(id)).toBe(session);
    expect(resolveSelection(session, null)).toEqual(["a", "b", "c"]);
    expect(resolveSelection(session, "2,0")).toEqual(["a", "c"]);
    // Out of range, negative, junk and duplicates are dropped.
    expect(resolveSelection(session, "0,0,3,-1,99,x,1.5")).toEqual(["a"]);
    expect(getSession("not-a-session")).toBeNull();
  });
});
