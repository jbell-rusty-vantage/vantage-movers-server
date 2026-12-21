import { toObjectId } from "../../../utils/objectId";
import type { HistoryLeadRef } from "./candidates";

export type ChangeOptions = { change_limit?: number; change_cursor?: string; changes_only?: boolean };
type Boundary = { _id: unknown; applied_at: Date };

function scope(lead: HistoryLeadRef) {
  return `v1:${lead.model}:${lead.id.toLowerCase()}:`;
}

/** A position, never authority. Mongo always gets its lead filter from the validated request. */
export function changePosition(lead: HistoryLeadRef, cursor: string) {
  if (cursor.length > 160 || !/^[\w-]+$/.test(cursor)) return null;
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const prefix = scope(lead);
  if (!decoded.startsWith(prefix) || Buffer.from(decoded).toString("base64url") !== cursor) return null;
  const match = /^(-?\d{1,16}):([a-f\d]{24})$/.exec(decoded.slice(prefix.length));
  if (!match) return null;
  const applied_at = new Date(Number(match[1]));
  if (!Number.isFinite(applied_at.getTime())) return null;
  return { applied_at, _id: toObjectId(match[2]) };
}

export function changeQuery(lead: HistoryLeadRef & ChangeOptions) {
  const limit = lead.change_limit ?? 50;
  const after = lead.change_cursor === undefined ? null : changePosition(lead, lead.change_cursor);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || (lead.change_cursor !== undefined && !after)) {
    throw new Error("Invalid history page");
  }
  const filter = {
    "entity.model": lead.model,
    "entity.id": lead.id.toLowerCase(),
    ...(after ? { $or: [
      { applied_at: { $lt: after.applied_at } },
      { applied_at: after.applied_at, _id: { $lt: after._id } },
    ] } : {}),
  };
  return { filter, limit, sort: { applied_at: -1, _id: -1 } as const };
}

export function changePage<T extends Boundary>(lead: HistoryLeadRef, limit: number, rows: T[]) {
  const changes = rows.slice(0, limit);
  const has_more = rows.length > limit;
  const last = changes[changes.length - 1];
  const next_cursor = has_more
    ? Buffer.from(scope(lead) + last.applied_at.getTime() + ":" + String(last._id)).toString("base64url")
    : null;
  return { changes, change_page: { limit, returned: changes.length, has_more, next_cursor } };
}
