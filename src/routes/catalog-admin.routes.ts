/**
 * Agents and merchants: Owner reads and edits, stored through the Operations Registry.
 * Mounted by `v1.routes.ts` behind `requireApiSecret`.
 */
import { Router, type Request, type Response } from "express";
import { connectMongo } from "../db";
import {
  requireRegistryReadActor,
  requireRegistryOwnerActor,
  previewRegistryDependency,
  setAgentActivation,
  setMerchantActivation,
  type RegistryCatalogItem,
} from "../services/operationsRegistry";
import {
  catalogCreateSchema,
  catalogListQuerySchema,
  catalogUpdateSchema,
  catalogActivationSchema,
} from "../validation/v1.validation";
import {
  createCatalogItem,
  getCatalogItem,
  listCatalogItems,
  updateCatalogItem,
  type CatalogItem,
  type CatalogKind,
} from "../services/catalog";
import { getValidObjectId, getVantageAuth, rejectRetiredDatabaseScope, sendError } from "./v1RouteHelpers";

const router = Router();

router.get("/api/v1/admin/catalog/agents", handleCatalogList("agents"));
router.get("/api/v1/admin/catalog/merchants", handleCatalogList("merchants"));
// The Operations Registry Agents and Users tabs read the Agent catalog here.
// These two paths were the Agent browse/detail reads (which took database_scope); they now serve
// the Agent catalog, so they keep the transitional 400 for a retired historical/combined scope.
router.get("/api/v1/admin/agents", rejectRetiredDatabaseScope, handleCatalogList("agents"));
router.get("/api/v1/admin/agents/:id", rejectRetiredDatabaseScope, handleCatalogDetail("agents"));
router.post("/api/v1/admin/agents", handleCatalogCreate("agents"));
router.patch("/api/v1/admin/agents/:id", handleCatalogUpdate("agents"));
router.post(
  "/api/v1/admin/agents/:id/activation",
  handleCatalogActivation("agents"),
);
router.get(
  "/api/v1/admin/agents/:id/dependencies",
  handleCatalogDependencies("agents"),
);
router.get("/api/v1/admin/merchants", handleCatalogList("merchants"));
router.get("/api/v1/admin/merchants/:id", handleCatalogDetail("merchants"));
router.post("/api/v1/admin/merchants", handleCatalogCreate("merchants"));
router.patch("/api/v1/admin/merchants/:id", handleCatalogUpdate("merchants"));
router.post(
  "/api/v1/admin/merchants/:id/activation",
  handleCatalogActivation("merchants"),
);
router.get(
  "/api/v1/admin/merchants/:id/dependencies",
  handleCatalogDependencies("merchants"),
);

function handleCatalogList(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      await connectMongo();
      requireRegistryReadActor(req, getVantageAuth(req));
      const parsed = catalogListQuerySchema.parse(req.query);
      const items = await listCatalogItems(kind, {
        includeInactive: parsed.include_inactive === true,
      });
      return res.json({ ok: true, data: { items } });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCatalogDetail(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      requireRegistryReadActor(req, getVantageAuth(req));
      const data = await getCatalogItem(kind, id);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCatalogCreate(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      await connectMongo();
      const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
      const parsed = catalogCreateSchema.parse(req.body);
      const data = await createCatalogItem(kind, parsed, actor);
      return res.status(201).json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCatalogUpdate(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
      const parsed = catalogUpdateSchema.parse(req.body);
      const data = await updateCatalogItem(kind, id, parsed, actor);
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCatalogActivation(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      const actor = requireRegistryOwnerActor(req, getVantageAuth(req));
      const parsed = catalogActivationSchema.parse(req.body);
      const command = { id, active: parsed.active, reason: parsed.reason };
      const item =
        kind === "agents"
          ? await setAgentActivation(command, actor)
          : await setMerchantActivation(command, actor);
      return res.json({ ok: true, data: toLegacyCatalogResponse(item) });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function handleCatalogDependencies(kind: CatalogKind) {
  return async (req: Request, res: Response) => {
    try {
      const id = getValidObjectId(req);
      await connectMongo();
      requireRegistryReadActor(req, getVantageAuth(req));
      const data = await previewRegistryDependency({
        entity_type: kind === "agents" ? "agent" : "merchant",
        entity_id: id,
      });
      return res.json({ ok: true, data });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}

function toLegacyCatalogResponse(item: RegistryCatalogItem): CatalogItem {
  const username = item.granot_crm_username ?? item.granot_identity?.username;
  return {
    id: item.id,
    _id: item.id,
    name: item.name,
    normalized_name: item.normalized_name,
    active: item.active,
    created_from: item.created_from,
    ...(item.role ? { role: item.role } : {}),
    ...(username ? { granot_crm_username: username } : {}),
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
  };
}

export default router;
