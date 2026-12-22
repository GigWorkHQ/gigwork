import { timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import { z } from "zod";
import { createSession, issueNonce, requireAuth, requireWalletSession, revokeSession } from "./auth.js";
import { allowedOrigins, config } from "./config.js";
import { corsMiddleware } from "./cors.js";
import { chain, gasWalletAddress } from "./escrow.js";
import { db } from "./db/index.js";
import { jobsRouter, teamJobsRouter } from "./jobs.js";
import { ApiError, asyncRoute, errorHandler } from "./http.js";
import { runKeeper } from "./keeper.js";
import { accountRouter, publicRouter, teamAccountRouter } from "./account.js";
import { batchesRouter, tasksRouter } from "./batches.js";
import { contractsRouter } from "./contracts.js";
import { gigsRouter } from "./gigs.js";
import { reviewsRouter, teamReviewsRouter } from "./reviews.js";
import { rateLimit } from "./ratelimit.js";
import { recoveryRouter } from "./recovery.js";
import { opsStatus } from "./ops.js";
import { mobileRouter } from "./mobile.js";
import { pairInput, pairingRouter, redeemPairingCode } from "./pairing.js";
import { agentRuntimeRouter } from "./agent-runtime.js";
import { publicAgentsRouter, selfAgentWorkersRouter, teamAgentWorkersRouter } from "./agent-workers.js";

const app = express();
app.set("trust proxy", config.TRUST_PROXY);
app.use(corsMiddleware(allowedOrigins));
app.use(express.json({ limit: "256kb" }));
app.use("/v1/auth", rateLimit({ name: "sign-in", perMinute: config.RATE_LIMIT_AUTH_PER_MINUTE }));
app.use("/v1", rateLimit({ name: "write", perMinute: config.RATE_LIMIT_WRITE_PER_MINUTE, methods: ["POST", "PUT", "PATCH", "DELETE"] }));

app.get("/health", (_request, response) =>
  response.json({ service: "gigwork-api", status: "ok", commit: process.env.GIT_SHA ?? "unknown" }),
);
app.get("/health/ready", asyncRoute(async (_request, response) => {
  await db.query("SELECT 1");
  response.json({ status: "ready" });
}));
// Public operating status: the gas wallet balance against its alert threshold, and payouts waiting or failed.
app.get("/health/ops", asyncRoute(async (_request, response) => {
  response.json({ data: await opsStatus() });
}));

app.get("/v1/config", (_request, response) =>
  response.json({
    data: {
      chainId: chain.id,
      chainName: chain.name,
      explorerUrl: chain.blockExplorers.default.url,
      rpcUrl: config.PUBLIC_RPC_URL ?? (chain.id === 4663 ? "https://rpc.mainnet.chain.robinhood.com" : "https://rpc.testnet.chain.robinhood.com"),
      usdg: { address: config.USDG_TOKEN_ADDRESS.toLowerCase(), decimals: config.USDG_DECIMALS },
      confirmations: config.RH_CONFIRMATIONS,
      // Public so anyone can check (and top up) the wallet that pays escrow gas.
      gasWallet: gasWalletAddress,
      rules: {
        jobReviewHours: config.JOB_REVIEW_HOURS,
        taskReviewHoursMin: 24,
        gigReviewHoursMin: 72,
        disputeWindowHours: config.DISPUTE_WINDOW_HOURS,
        reviewerDrawDelayMinutes: config.REVIEW_DRAW_DELAY_MINUTES,
        reviewerDeadlineHours: config.REVIEW_DEADLINE_HOURS,
        hourlyFloorUsdg: "6",
      },
    },
  }),
);

const authRouter = Router();
authRouter.post("/nonce", asyncRoute(async (request, response) => {
  const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).parse(request.body?.address);
  response.json({ data: await issueNonce(address, request.header("origin")) });
}));
authRouter.post("/verify", asyncRoute(async (request, response) => {
  const input = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/), nonce: z.string().min(1), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) }).parse(request.body);
  response.json({ data: await createSession({ ...input, signature: input.signature as `0x${string}` }) });
}));
authRouter.post("/logout", requireAuth, requireWalletSession, asyncRoute(async (request, response) => {
  await revokeSession(request);
  response.status(204).end();
}));
// The Android companion app trades a pairing code from the web for a device session. Under /v1/auth, so it shares
// the sign-in rate limit, which is what makes guessing codes hopeless.
authRouter.post("/pair", asyncRoute(async (request, response) => {
  response.status(201).json({ data: await redeemPairingCode(pairInput.parse(request.body ?? {})) });
}));
authRouter.get("/me", requireAuth, (request, response) => response.json({ data: request.auth }));

const cronRouter = Router();
cronRouter.post("/settle", asyncRoute(async (request, response) => {
  const supplied = request.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(config.CRON_SECRET);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ApiError(401, "cron_unauthorized", "A valid cron bearer token is required.");
  void runKeeper().catch((error) => console.error("Keeper run failed:", error));
  response.status(202).json({ data: { status: "reconciliation_started" } });
}));

app.use("/v1/auth", authRouter);
// Mounted before the /v1 routers that require a session, which would otherwise answer the cron bearer with 401.
app.use("/v1/cron", cronRouter);
app.use("/v1/runtime", agentRuntimeRouter);
app.use("/v1/jobs", jobsRouter);
app.use("/v1/team", teamJobsRouter);
app.use("/v1/team", teamAgentWorkersRouter);
app.use("/v1/team", teamReviewsRouter);
app.use("/v1/team", teamAccountRouter);
app.use("/v1/batches", batchesRouter);
app.use("/v1/tasks", tasksRouter);
app.use("/v1/gigs", gigsRouter);
app.use("/v1/contracts", contractsRouter);
app.use("/v1/reviews", reviewsRouter);
app.use("/v1/public", publicRouter);
app.use("/v1/agents", publicAgentsRouter);
app.use("/v1/agents", selfAgentWorkersRouter);
app.use("/v1/mobile", mobileRouter);
app.use("/v1", recoveryRouter);
app.use("/v1", pairingRouter);
app.use("/v1", accountRouter);
app.use((_request, _response, next) => next(new ApiError(404, "not_found", "This endpoint does not exist.")));
app.use(errorHandler);

export { app };
