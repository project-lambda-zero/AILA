import { describe, expect, it } from "vitest";

import { parseNotificationList, parseUnreadNotifications } from "./notifications";

const notification = {
  id: "ntf-1",
  user_id: "user-1",
  title: "budget warning",
  body: "The investigation budget is nearly exhausted.",
  category: "budget",
  source_module: "vr",
  source_entity_id: "inv-1",
  is_read: false,
  created_at: "2026-12-25T00:00:00Z",
  read_at: null,
};

describe("notification response parsing", () => {
  it("accepts a valid list without changing its rows", () => {
    expect(parseNotificationList([notification])).toEqual([notification]);
    expect(parseUnreadNotifications({ unread_count: 1, items: [notification] })).toEqual({
      unread_count: 1,
      items: [notification],
    });
  });

  it("rejects a non-array list instead of presenting it as no notifications", () => {
    expect(() => parseNotificationList({ items: [] })).toThrow("expected an array");
    expect(() => parseNotificationList(null)).toThrow("expected an array");
  });

  it("rejects malformed rows and unread items instead of dropping them", () => {
    expect(() => parseNotificationList([{ ...notification, is_read: "false" }])).toThrow("invalid row 1");
    expect(() => parseUnreadNotifications({ unread_count: 0, items: {} })).toThrow("Malformed unread notifications");
    expect(() => parseUnreadNotifications({ unread_count: 1, items: [null] })).toThrow("invalid row 1");
  });
});
