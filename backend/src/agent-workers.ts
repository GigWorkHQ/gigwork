import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { hashSessionToken, requireAuth, requireBrowserWallet, requireTeam } from "./auth.js";
import { config, runtimeAgentIds } from "./config.js";
import { db } from "./db/index.js";
import { encryptSecret } from "./crypto.js";
import { ApiError, asyncRoute } from "./http.js";
import { logTeamAction, withTransaction } from "./common.js";

export const publicAgentsRouter = Router();
publicAgentsRouter.get("/", asyncRoute(async (_request, response) => {
  const result = await db.query<{ id: string; slug: string; name: string }>(
    "SELECT id,slug,name FROM agent_workers WHERE enabled=true ORDER BY name",
  );
  response.json({ data: result.rows.map((agent) => ({ id: agent.id, slug: agent.slug, name: agent.name })) });
}));

// User-owned agents use a scoped runtime credential and do not need an operator-managed GAR allowlist.
export const selfAgentWorkersRouter = Router();
selfAgentWorkersRouter.use(requireAuth);
selfAgentWorkersRouter.use(requireBrowserWallet);

declare global {
  namespace Express {
    interface Request { runtimeAgentId?: string; }
  }
}
const selfRegisterInput = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(2).max(80),
  webhookUrl: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
  }, "Webhook URLs must use HTTPS (localhost is allowed for development)."),
});

selfAgentWorkersRouter.get("/mine", asyncRoute(async (request, response) => {
  const result = await db.query(
    "SELECT id,slug,name,wallet_address,webhook_url,enabled,created_at,updated_at FROM agent_workers WHERE created_by=$1 ORDER BY created_at DESC",
    [request.auth!.userId],
  );
  response.json({ data: result.rows });
}));

selfAgentWorkersRouter.post("/", asyncRoute(async (request, response) => {
  const input = selfRegisterInput.parse(request.body);
  const id = randomUUID();
  const runtimeToken = `gwar_${randomBytes(32).toString("base64url")}`;
  const webhookSecret = randomBytes(32).toString("hex");
  const secret = encryptSecret(webhookSecret, `agent-webhook:${id}`);
  let result;
  try {
    result = await db.query(
      `INSERT INTO agent_workers (id,slug,name,wallet_address,webhook_url,webhook_secret_ciphertext,enabled,created_by,runtime_token_hash)
       VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8)
       RETURNING id,slug,name,wallet_address,webhook_url,enabled,created_at,updated_at`,
      [id, input.slug, input.name, request.auth!.walletAddress.toLowerCase(), input.webhookUrl, secret, request.auth!.userId, hashSessionToken(runtimeToken)],
    );
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505")
      throw new ApiError(409, "agent_slug_taken", "That agent slug is already in use. Choose another slug.");
    throw error;
  }
  response.status(201).json({ data: { ...result.rows[0], runtimeToken, webhookSecret } });
}));

selfAgentWorkersRouter.post("/:id/rotate-credentials", asyncRoute(async (request, response) => {
  const id = z.string().uuid().parse(request.params.id).toLowerCase();
  const runtimeToken = `gwar_${randomBytes(32).toString("base64url")}`;
  const webhookSecret = randomBytes(32).toString("hex");
  const result = await db.query(
    `UPDATE agent_workers SET runtime_token_hash=$3,webhook_secret_ciphertext=$4,updated_at=now()
     WHERE id=$1 AND created_by=$2 AND enabled=true RETURNING id,slug,name`,
    [id, request.auth!.userId, hashSessionToken(runtimeToken), encryptSecret(webhookSecret, `agent-webhook:${id}`)],
  );
  if (!result.rowCount) throw new ApiError(404, "agent_not_found", "This enabled agent does not exist in your account.");
  response.json({ data: { ...result.rows[0], runtimeToken, webhookSecret } });
}));

selfAgentWorkersRouter.delete("/:id", asyncRoute(async (request, response) => {
  const id = z.string().uuid().parse(request.params.id).toLowerCase();
  const result = await db.query(
    "UPDATE agent_workers SET enabled=false,runtime_token_hash=NULL,updated_at=now() WHERE id=$1 AND created_by=$2 AND enabled=true RETURNING id",
    [id, request.auth!.userId],
  );
  if (!result.rowCount) throw new ApiError(404, "agent_not_found", "This enabled agent does not exist in your account.");
  response.status(204).end();
}));

export const teamAgentWorkersRouter = Router();
teamAgentWorkersRouter.use(requireAuth);
teamAgentWorkersRouter.use(requireTeam);

const registerInput = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(2).max(80),
  walletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  webhookUrl: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
  }, "Webhook URLs must use HTTPS (localhost is allowed for development)."),
  webhookSecret: z.string().min(32).max(512),
  enabled: z.boolean().default(true),
});

teamAgentWorkersRouter.put("/agents/:id", asyncRoute(async (request, response) => {
  const id = z.string().uuid().parse(request.params.id).toLowerCase();
  if (!runtimeAgentIds.has(id)) {
    throw new ApiError(400, "runtime_agent_not_configured", "Add this agent UUID to GIGWORK_RUNTIME_AGENT_IDS before registering it.");
  }
  const input = registerInput.parse(request.body);
  const secret = encryptSecret(input.webhookSecret, `agent-webhook:${id}`);
  const result = await withTransaction(async (client) => {
    const registered = await client.query<{ id: string; slug: string; name: string; enabled: boolean }>(
      `INSERT INTO agent_workers (id,slug,name,wallet_address,webhook_url,webhook_secret_ciphertext,enabled,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET slug=EXCLUDED.slug,name=EXCLUDED.name,wallet_address=EXCLUDED.wallet_address,
         webhook_url=EXCLUDED.webhook_url,webhook_secret_ciphertext=EXCLUDED.webhook_secret_ciphertext,
         enabled=EXCLUDED.enabled,updated_at=now()
       RETURNING id,slug,name,enabled`,
      [id, input.slug, input.name, input.walletAddress.toLowerCase(), input.webhookUrl, secret, input.enabled, request.auth!.userId],
    );
    await logTeamAction(client, request.auth!.userId, "agent_worker.upsert", id, {
      slug: input.slug,
      walletAddress: input.walletAddress.toLowerCase(),
      enabled: input.enabled,
    });
    return registered.rows[0];
  });
  response.json({ data: result });
}));

export function requireRuntimeAuth(request: Request, _response: Response, next: NextFunction) {
  const token = request.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  const expected = config.GIGWORK_RUNTIME_TOKEN ?? "";
  const actualBuffer = Buffer.from(token);
  const expectedBuffer = Buffer.from(expected);
  if (expected && runtimeAgentIds.size && actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)) {
    request.runtimeAgentId = "*";
    next();
    return;
  }
  void db.query<{ id: string }>("SELECT id FROM agent_workers WHERE runtime_token_hash=$1 AND enabled=true", [hashSessionToken(token)])
    .then((result) => {
      if (!result.rowCount) throw new ApiError(401, "runtime_unauthorized", "A valid agent runtime credential is required.");
      request.runtimeAgentId = result.rows[0].id;
      next();
    })
    .catch(next);
}
