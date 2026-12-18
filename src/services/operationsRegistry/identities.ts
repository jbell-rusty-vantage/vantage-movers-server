import { randomUUID } from "node:crypto";
import type { Collection } from "mongodb";
import { Types } from "mongoose";
import { z } from "zod";
import { insightsCollection } from "../insights/catalog";
import { REGISTRY_ERROR_CODES } from "../errors/registryErrorCodes";
import { RegistryError } from "./errors";
import { withRegistryMutation } from "./registryAudit";
import type { RegistryActorContext } from "./types";

const reference = z.string().regex(/^identities\/[0-9a-f-]{36}\.jpg$/);
export const identityKey = z.object({ kind: z.enum(["agent", "source_company"]), id: z.string().regex(/^[a-f0-9]{24}$/) });
export const identityEdit = identityKey
  .extend({
    previous: reference.nullable(),
    jpeg: z
      .string()
      .max(65536)
      .regex(/^\/9j\/[a-zA-Z0-9+/]+=*$/)
      .nullable(),
  })
  .strict();
type Key = z.infer<typeof identityKey>;
type Edit = z.infer<typeof identityEdit>;
const collection = (kind: Key["kind"]) => insightsCollection(kind === "agent" ? "agents" : "lead_source_companies");
const filter = ({ kind, id }: Key) => ({ _id: new Types.ObjectId(id), ...(kind === "agent" ? { active: true } : {}) });
// One small private thumbnail per entity. Replacements share the reference and audit transaction.
type Thumbnail = { _id: string; ref: string; jpeg: string };
const thumbnails = () => insightsCollection("registry_thumbnails") as unknown as Collection<Thumbnail>;
const thumbnailId = ({ kind, id }: Key) => kind + ":" + id;

export async function listIdentities() {
  const rows = await Promise.all(
    (["agent", "source_company"] as const).map(async (kind) => {
      const docs = await collection(kind)
        .find(kind === "agent" ? { active: true } : {}, {
          projection: { name: 1, owner_label: 1, company_slug: 1, image_ref: 1 },
        })
        .sort({ name: 1 })
        .limit(501)
        .toArray();
      if (docs.length > 500) throw Error("Identity directory exceeds the supported size");
      return docs.map((d) => ({
        kind,
        id: String(d._id),
        name: d.owner_label || d.name,
        slug: d.company_slug,
        ref: d.image_ref ?? null,
      }));
    }),
  );
  return { items: rows.flat() };
}

export async function readIdentity(key: Key) {
  const doc = await collection(key.kind).findOne(filter(key), { projection: { image_ref: 1 } });
  if (!doc?.image_ref) return { jpeg: null };
  const file = await thumbnails().findOne({ _id: thumbnailId(key), ref: reference.parse(doc.image_ref) });
  if (!file) throw Error("Image unavailable");
  return { jpeg: file.jpeg };
}

export function identityPlan(input: Edit, next: string | null) {
  return {
    match: { ...filter(input), image_ref: input.previous },
    change: next
      ? { $set: { image_ref: next, updatedAt: new Date() } }
      : { $unset: { image_ref: "" }, $set: { updatedAt: new Date() } },
    audit: {
      entityType: input.kind,
      entityId: input.id,
      action: "update" as const,
      reason: next ? (input.previous ? "Replaced image" : "Selected image") : "Restored initials",
      before: { image_ref: input.previous },
      after: { image_ref: next },
    },
  };
}

export async function saveIdentity(input: Edit, actor: RegistryActorContext) {
  const next = input.jpeg ? "identities/" + randomUUID() + ".jpg" : null;
  const plan = identityPlan(input, next);
  const conflict = () =>
    new RegistryError("Image changed or record unavailable. Reload before saving.", {
      registryCode: REGISTRY_ERROR_CODES.STALE_REVISION,
    });
  if (next && input.jpeg) {
    const data = Buffer.from(input.jpeg, "base64");
    if (data.length > 49152 || data.length < 100 || data.readUInt16BE(data.length - 2) !== 0xffd9) throw Error("Invalid JPEG");
  }
  await withRegistryMutation({
    actor,
    audit: plan.audit,
    mutate: async (session) => {
      const updated = await collection(input.kind).updateOne(plan.match, plan.change, { session });
      if (!updated.matchedCount) throw conflict();
      const _id = thumbnailId(input);
      if (next && input.jpeg) {
        await thumbnails().updateOne({ _id }, { $set: { ref: next, jpeg: input.jpeg } }, { upsert: true, session });
      } else {
        await thumbnails().deleteOne({ _id }, { session });
      }
    },
  });
  return { ref: next };
}
