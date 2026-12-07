import { describe, it, expect } from "vitest";
import { receiptFor } from "./receipts";
import { grace, makeChat, me } from "@/test/fixtures/messages";

const sentAt = "2026-01-01T10:05:00.000Z";
const before = "2026-01-01T10:00:00.000Z";
const after = "2026-01-01T10:06:00.000Z";

describe("receiptFor (direct chat)", () => {
  const chatWith = (lastReadAt: string | null, lastDeliveredAt: string | null) =>
    makeChat({ readStates: [{ user: grace._id, lastReadAt, lastDeliveredAt }] });

  it("is sent until it reaches the other person's device", () => {
    expect(receiptFor(sentAt, chatWith(before, before), me._id).status).toBe("sent");
    expect(receiptFor(sentAt, makeChat(), me._id).status).toBe("sent");
  });

  it("is delivered once it reached a device, seen once read", () => {
    expect(receiptFor(sentAt, chatWith(before, after), me._id).status).toBe("delivered");
    const seen = receiptFor(sentAt, chatWith(after, after), me._id);
    expect(seen.status).toBe("seen");
    expect(seen.seenBy.map((m) => m._id)).toEqual([grace._id]);
  });
});

describe("receiptFor (group)", () => {
  const bob = { _id: "u-bob", name: "Bob", avatar: "", isOnline: false, lastSeen: before };
  const group = makeChat({
    type: "group",
    members: [...makeChat().members, bob],
    readStates: [
      { user: grace._id, lastReadAt: after, lastDeliveredAt: after },
      { user: bob._id, lastReadAt: before, lastDeliveredAt: after },
    ],
  });

  it("lists who has seen it and is seen only when everyone has", () => {
    const receipt = receiptFor(sentAt, group, me._id);
    expect(receipt.seenBy.map((m) => m.name)).toEqual([grace.name]);
    expect(receipt.status).toBe("delivered");
  });
});
