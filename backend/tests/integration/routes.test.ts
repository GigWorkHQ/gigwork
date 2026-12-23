import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import {
  call, chain, config, createBatch, createJob, db, enabled, newUser, sendUsdg, startApp, stopApp, teamUser, usdg, type User,
} from "./harness.js";

describe.skipIf(!enabled)("routes against real Postgres", () => {
  beforeAll(startApp);
  afterAll(stopApp);

  // ---------- auth ----------

  describe("sign-in", () => {
    test("a SIWE signature opens a session and its nonce cannot be replayed", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      const nonce = await call("POST", "/v1/auth/nonce", undefined, { address: account.address });
      expect(nonce.status).toBe(200);
      const signature = await account.signMessage({ message: nonce.body.data.message });
      const verify = await call("POST", "/v1/auth/verify", undefined, { address: account.address, nonce: nonce.body.data.nonce, signature });
      expect(verify.status).toBe(200);
      const me = await call("GET", "/v1/auth/me", verify.body.data.token);
      expect(me.body.data.walletAddress).toBe(account.address.toLowerCase());
      const replay = await call("POST", "/v1/auth/verify", undefined, { address: account.address, nonce: nonce.body.data.nonce, signature });
      expect(replay.status).toBeGreaterThanOrEqual(400);
    });

    test("a signature from another wallet is refused", async () => {
      const victim = privateKeyToAccount(generatePrivateKey());
      const attacker = privateKeyToAccount(generatePrivateKey());
      const nonce = await call("POST", "/v1/auth/nonce", undefined, { address: victim.address });
      const signature = await attacker.signMessage({ message: nonce.body.data.message });
      const verify = await call("POST", "/v1/auth/verify", undefined, { address: victim.address, nonce: nonce.body.data.nonce, signature });
      expect(verify.status).toBe(401);
    });

    test("protected routes need a bearer token", async () => {
      for (const path of ["/v1/jobs/mine", "/v1/batches/mine", "/v1/recoverable", "/v1/team/reviews", "/v1/referrals"])
        expect((await call("GET", path)).status).toBe(401);
    });
  });

  // ---------- ownership ----------

  describe("ownership", () => {
    let owner: User;
    let stranger: User;
    beforeAll(async () => { owner = await newUser(); stranger = await newUser(); });

    test("only the client can cancel or fund a job", async () => {
      const job = await createJob(owner);
      expect((await call("POST", `/v1/jobs/${job.id}/cancel`, stranger.token)).status).toBe(403);
      expect((await call("POST", `/v1/jobs/${job.id}/fund`, stranger.token, { transactionHash: `0x${"1".repeat(64)}` })).status).toBe(403);
    });

    test("an unfunded batch is invisible to others and only its client can close it", async () => {
      const batch = await createBatch(owner);
      expect((await call("GET", `/v1/batches/${batch.id}`, stranger.token)).status).toBe(404);
      expect((await call("POST", `/v1/batches/${batch.id}/close`, stranger.token)).status).toBeGreaterThanOrEqual(403);
    });

    test("only the client can recover an escrow", async () => {
      const batch = await createBatch(owner);
      const escrow = (await db.query("SELECT escrow_id FROM batches WHERE id=$1", [batch.id])).rows[0].escrow_id;
      expect((await call("POST", `/v1/escrows/${escrow}/recover`, stranger.token)).status).toBe(404);
    });
  });

  // ---------- team powers (L-1) ----------

  describe("team routes", () => {
    test("a team wallet session works, its API key and other wallets do not", async () => {
      const team = await teamUser();
      expect((await call("GET", "/v1/team/reviewers", team.token)).status).toBe(200);
      const key = await call("POST", "/v1/me/api-keys", team.token, { label: "ci" });
      expect(key.status).toBe(201);
      const viaKey = await call("GET", "/v1/team/reviewers", key.body.data.key);
      expect(viaKey.status).toBe(403);
      expect(viaKey.body.error.code).toBe("wallet_session_required");
      const outsider = await newUser();
      expect((await call("GET", "/v1/team/reviewers", outsider.token)).status).toBe(403);
    });

    test("reviewer changes are written to the team action log", async () => {
      const team = await teamUser();
      const reviewer = await newUser();
      expect((await call("POST", "/v1/team/reviewers", team.token, { user: reviewer.wallet })).status).toBe(201);
      expect((await call("POST", `/v1/team/reviewers/${reviewer.id}/deactivate`, team.token)).status).toBe(200);
      const log = await call("GET", "/v1/team/actions", team.token);
      const actions = log.body.data.filter((a: any) => a.subjectId === reviewer.id).map((a: any) => a.action);
      expect(actions).toEqual(expect.arrayContaining(["reviewer.add", "reviewer.deactivate"]));
    });
  });

  // ---------- GigWork Agents Runtime ----------

  describe("self-service agent registration", () => {
    test.skipIf(!config.GIGWORK_RUNTIME_TOKEN)("wallet users get an agent ID and webhook secret while GAR keeps the shared runtime token", async () => {
      const owner = await newUser();
      const created = await call("POST", "/v1/agents", owner.token, {
        name: "Derek", slug: `derek-${owner.id.slice(0, 8)}`, webhookUrl: "https://8.8.8.8/gigwork",
      });
      expect(created.status).toBe(201);
      expect(created.body.data.runtimeToken).toBeUndefined();
      expect(created.body.data.webhookSecret).toHaveLength(64);
      expect(created.body.data.wallet_address).toBe(owner.wallet.toLowerCase());
      const agentId = created.body.data.id;
      expect((await call("POST", "/v1/agents", owner.token, {
        name: "Loopback agent", slug: `loopback-${owner.id.slice(0, 8)}`, webhookUrl: "https://127.0.0.1/gigwork",
      })).status).toBe(400);
      expect((await call("GET", "/v1/agents/mine", owner.token)).body.data.map((a: any) => a.id)).toContain(agentId);
      expect((await call("GET", "/v1/agents")).body.data).toContainEqual({ id: agentId, slug: created.body.data.slug, name: "Derek" });
      expect((await call("GET", `/v1/runtime/jobs/${randomUUID()}`, config.GIGWORK_RUNTIME_TOKEN)).status).toBe(404);
      expect((await call("GET", `/v1/runtime/jobs/${randomUUID()}`, "wrong-runtime-token")).status).toBe(401);

      const stranger = await newUser();
      expect((await call("GET", "/v1/agents/mine", stranger.token)).body.data).toHaveLength(0);
      expect((await call("POST", `/v1/agents/${agentId}/rotate-credentials`, stranger.token)).status).toBe(404);
      const ownerApiKey = await call("POST", "/v1/me/api-keys", owner.token, { label: "agent setup test" });
      expect((await call("POST", "/v1/agents", ownerApiKey.body.data.key, {
        name: "Blocked agent", slug: `blocked-${owner.id.slice(0, 8)}`, webhookUrl: "https://8.8.8.8/gigwork",
      })).status).toBe(403);
      const rotated = await call("POST", `/v1/agents/${agentId}/rotate-credentials`, owner.token);
      expect(rotated.status).toBe(200);
      expect(rotated.body.data.webhookSecret).not.toBe(created.body.data.webhookSecret);
      expect((await call("GET", `/v1/runtime/jobs/${randomUUID()}`, config.GIGWORK_RUNTIME_TOKEN)).status).toBe(404);

      expect((await call("DELETE", `/v1/agents/${agentId}`, owner.token)).status).toBe(204);
      expect((await call("GET", `/v1/runtime/jobs/${randomUUID()}`, rotated.body.data.runtimeToken)).status).toBe(401);
      expect((await call("GET", "/v1/agents/mine", owner.token)).body.data[0].enabled).toBe(false);
    });
  });

  // ---------- GigWork Agents Runtime ----------

  describe("agent worker runtime", () => {
    test.skipIf(!process.env.GIGWORK_RUNTIME_TOKEN)("a registered agent receives only its funded jobs and submits through the normal review lifecycle", async () => {
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const runtimeToken = process.env.GIGWORK_RUNTIME_TOKEN!;
      const team = await teamUser();
      const agentWallet = (await newUser()).wallet;
      const registered = await call("PUT", `/v1/team/agents/${agentId}`, team.token, {
        slug: "judge",
        name: "Judge",
        walletAddress: agentWallet,
        webhookUrl: "https://8.8.8.8/webhooks/judge",
        webhookSecret: "test-runtime-webhook-secret-0123456789abcdef",
      });
      expect(registered.status).toBe(200);
      expect((await call("GET", "/v1/agents")).body.data).toContainEqual({ id: agentId, slug: "judge", name: "Judge" });
      expect(JSON.stringify((await call("GET", "/v1/agents")).body)).not.toContain("webhookSecret");

      const client = await newUser();
      const created = await call("POST", "/v1/jobs", client.token, {
        title: "Judge two summaries",
        description: "Compare the two summaries and explain which is more accurate.",
        acceptanceCriteria: ["Choose one summary", "Explain the decision"],
        asset: "usdg",
        amount: "1",
        agentId,
      });
      expect(created.status).toBe(201);
      expect(created.body.data.agent.id).toBe(agentId);
      expect((await call("GET", "/v1/jobs/ready")).body.data.some((job: any) => job.id === created.body.data.id)).toBe(false);
      expect((await call("GET", `/v1/runtime/jobs/${created.body.data.id}`, "wrong-runtime-token" )).status).toBe(401);
      expect((await call("GET", `/v1/runtime/jobs/${created.body.data.id}`, runtimeToken)).status).toBe(404);

      const txHash = sendUsdg(client.wallet, created.body.data.escrowAddress, usdg(1));
      const funded = await call("POST", `/v1/jobs/${created.body.data.id}/fund`, client.token, { transactionHash: txHash });
      expect(funded.status).toBe(200);
      const pendingEvent = await db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM agent_runtime_events WHERE job_id=$1 AND status='pending'",
        [created.body.data.id],
      );
      expect(pendingEvent.rows[0].count).toBe("1");

      // A person who learns the job ID cannot take it from the agent through the human claim route.
      const outsider = await newUser();
      const humanClaim = await call("POST", `/v1/jobs/${created.body.data.id}/claim`, outsider.token);
      expect(humanClaim.status).toBe(403);
      expect(humanClaim.body.error.code).toBe("agent_job");

      const job = await call("GET", `/v1/runtime/jobs/${created.body.data.id}`, runtimeToken);
      expect(job.status).toBe(200);
      expect(job.body.data.brief).toContain("Compare the two summaries");
      expect((await call("POST", `/v1/runtime/jobs/${created.body.data.id}/claim`, runtimeToken, {})).status).toBe(200);
      const submission = await call("POST", `/v1/runtime/jobs/${created.body.data.id}/submissions`, runtimeToken, {
        summary: "Evaluation complete",
        deliverable: "Summary A is more accurate because it follows the supplied facts.",
        evidence: [],
      });
      expect(submission.status).toBe(201);
      const stored = await call("GET", `/v1/jobs/${created.body.data.id}`, client.token);
      expect(stored.body.data.status).toBe("submitted");
      expect(stored.body.data.doerWallet).toBe(agentWallet);

      const revised = await call("POST", `/v1/jobs/${created.body.data.id}/revisions`, client.token, { feedback: "Mention the strongest supporting fact." });
      expect(revised.status).toBe(200);
      const revisionEventCount = await db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM agent_runtime_events WHERE job_id=$1 AND event_type='job.revision_requested' AND status='pending'",
        [created.body.data.id],
      );
      expect(revisionEventCount.rows[0].count).toBe("1");
      const revisionJob = await call("GET", `/v1/runtime/jobs/${created.body.data.id}`, runtimeToken);
      expect(revisionJob.body.data.status).toBe("revision_requested");
      expect(revisionJob.body.data.revision).toEqual({
        feedback: "Mention the strongest supporting fact.",
        previousDeliverable: "Summary A is more accurate because it follows the supplied facts.",
      });
      const secondSubmission = await call("POST", `/v1/runtime/jobs/${created.body.data.id}/submissions`, runtimeToken, {
        summary: "Revised evaluation",
        deliverable: "Summary A is more accurate because it follows the supplied facts, especially the stated dates.",
        evidence: [],
      });
      expect(secondSubmission.status).toBe(201);
      expect(secondSubmission.body.data.revision).toBe(2);

      const eventId = "test-agent-event-1";
      const receipt = { eventId, agentId };
      expect((await call("POST", "/v1/runtime/event-receipts/claim", runtimeToken, receipt)).body.data.claimed).toBe(true);
      expect((await call("POST", "/v1/runtime/event-receipts/claim", runtimeToken, receipt)).body.data.state).toBe("processing");
      await call("POST", "/v1/runtime/event-receipts/complete", runtimeToken, receipt);
      const replay = await call("POST", "/v1/runtime/event-receipts/claim", runtimeToken, receipt);
      expect(replay.body.data).toEqual({ claimed: false, state: "completed" });
    });
  });

  // ---------- amounts and limits (L-3) ----------

  describe("listing limits", () => {
    test("amounts below the minimum are refused everywhere", async () => {
      const client = await newUser();
      const job = await call("POST", "/v1/jobs", client.token, {
        title: "Dust job", description: "x", acceptanceCriteria: ["x"], asset: "usdg", amount: "0.000001",
      });
      expect(job.status).toBe(400);
      expect(job.body.error.code).toBe("amount_below_minimum");
      const gig = await call("POST", "/v1/gigs", client.token, {
        title: "Dust gig", description: "A gig with a dust milestone.", category: "writing", reviewHours: 72,
        milestones: [{ title: "One", description: "x", amount: "0.01" }],
      });
      expect(gig.status).toBe(400);
    });

    test("a client can post at most DAILY_CREATE_LIMIT items a day", async () => {
      const client = await newUser();
      await db.query(
        `INSERT INTO jobs (client_id,title,description,acceptance_criteria,asset,amount_raw,token_address)
         SELECT $1,'Seeded job','x','["x"]','usdg',1000000,$2 FROM generate_series(1,$3)`,
        [client.id, config.USDG_TOKEN_ADDRESS.toLowerCase(), config.DAILY_CREATE_LIMIT],
      );
      const over = await call("POST", "/v1/jobs", client.token, {
        title: "One too many", description: "x", acceptanceCriteria: ["x"], asset: "usdg", amount: "1",
      });
      expect(over.status).toBe(429);
    });
  });

  // ---------- referral farming (H-1) ----------

  describe("referrals", () => {
    async function completedJobs(clientId: string, doerId: string, count: number, amountRaw = 1_000_000n) {
      await db.query(
        `INSERT INTO jobs (client_id,doer_id,title,description,acceptance_criteria,asset,amount_raw,token_address,status)
         SELECT $1,$2,'Done job','x','["x"]','usdg',$3,$4,'completed' FROM generate_series(1,$5)`,
        [clientId, doerId, amountRaw.toString(), config.USDG_TOKEN_ADDRESS.toLowerCase(), count],
      );
    }
    async function referredPair() {
      const referrer = await newUser();
      const referee = await newUser();
      const code = (await call("GET", "/v1/referrals", referrer.token)).body.data.code;
      expect((await call("POST", "/v1/referrals/redeem", referee.token, { code })).status).toBe(200);
      await db.query("UPDATE users SET referred_at=now()-interval '30 days' WHERE id=$1", [referee.id]);
      return { referrer, referee };
    }
    const bonuses = async (user: User) => (await call("GET", "/v1/referrals", user.token)).body.data.bonuses;
    // A real customer: on GigWork for months, and has paid other, unrelated workers.
    async function establishedClient() {
      const client = await newUser();
      await db.query("UPDATE users SET created_at=now()-interval '90 days' WHERE id=$1", [client.id]);
      for (let i = 0; i < 2; i++) await completedJobs(client.id, (await newUser()).id, 1);
      return client;
    }

    test("fresh wallets posing as clients do not count, even paying real amounts (R-1)", async () => {
      const { referee } = await referredPair();
      // Three brand-new client wallets, each paying the referee 1 USDG x 4. The money just loops back to the farmer.
      for (let i = 0; i < 3; i++) await completedJobs((await newUser()).id, referee.id, 4);
      expect(await bonuses(referee)).toEqual([]);
      // Old wallets that have never paid anyone else don't count either.
      for (let i = 0; i < 3; i++) {
        const aged = await newUser();
        await db.query("UPDATE users SET created_at=now()-interval '90 days' WHERE id=$1", [aged.id]);
        await completedJobs(aged.id, referee.id, 4);
      }
      expect(await bonuses(referee)).toEqual([]);
      const progress = (await call("GET", "/v1/referrals", referee.token)).body.data.myProgress;
      expect(progress).toMatchObject({ approved: 0, clients: 0 });
    });

    test("swapping work with the referee does not count: a client the referee has paid is linked", async () => {
      const { referee } = await referredPair();
      const partners = [];
      for (let i = 0; i < 3; i++) partners.push(await establishedClient());
      for (const partner of partners) {
        await completedJobs(partner.id, referee.id, 4);
        await completedJobs(referee.id, partner.id, 1); // the referee pays them back
      }
      expect(await bonuses(referee)).toEqual([]);
    });

    test("self-dealt work never qualifies: referrer as client, or one client, or dust", async () => {
      const { referrer, referee } = await referredPair();
      await completedJobs(referrer.id, referee.id, 12);              // the referrer paying the referee
      const sock = await newUser();
      await completedJobs(sock.id, referee.id, 12, 1n);             // a fresh wallet paying dust
      const single = await newUser();
      await completedJobs(single.id, referee.id, 12);                // one real client
      expect(await bonuses(referee)).toEqual([]);
      expect(await bonuses(referrer)).toEqual([]);
    });

    test("clients linked through the referral graph do not count", async () => {
      const { referrer, referee } = await referredPair();
      // Three "clients" the referrer invited: the farm's natural shape.
      for (let i = 0; i < 3; i++) {
        const sock = await newUser();
        await db.query("UPDATE users SET referred_by=$2,referred_at=now() WHERE id=$1", [sock.id, referrer.id]);
        await completedJobs(sock.id, referee.id, 4);
      }
      expect(await bonuses(referee)).toEqual([]);
    });

    test("real third-party work creates bonuses that wait for team approval before a claim", async () => {
      const { referrer, referee } = await referredPair();
      for (let i = 0; i < 3; i++) await completedJobs((await establishedClient()).id, referee.id, 4);
      const [bonus] = await bonuses(referee);
      expect(bonus.status).toBe("pending_review");
      expect((await call("POST", `/v1/referrals/bonuses/${bonus.id}/claim`, referee.token)).body.error.code).toBe("bonus_pending_review");
      expect((await bonuses(referrer))[0].status).toBe("pending_review");

      const team = await teamUser();
      const pending = await call("GET", "/v1/team/referral-bonuses", team.token);
      const review = pending.body.data.find((b: any) => b.id === bonus.id);
      expect(review.distinctClients).toBe(3);
      expect(review.clients).toHaveLength(3);
      expect(review.clients.every((c: any) => c.counted && c.otherWorkers === 2 && c.items === 4)).toBe(true);
      expect((await call("POST", `/v1/team/referral-bonuses/${bonus.id}/approve`, team.token)).status).toBe(200);
      expect((await call("POST", `/v1/team/referral-bonuses/${bonus.id}/approve`, team.token)).status).toBe(409);

      // The vault holds less than the bonus: the claim waits and the bonus stays claimable.
      const empty = await call("POST", `/v1/referrals/bonuses/${bonus.id}/claim`, referee.token);
      expect(empty.body.error.code).toBe("bonus_budget_exhausted");
      const vault = (await db.query("SELECT address FROM escrow_accounts WHERE kind='bonus_vault'")).rows[0].address;
      chain.balances.set(vault, usdg(Number(config.REFERRAL_BONUS_USDG)));
      expect((await call("POST", `/v1/referrals/bonuses/${bonus.id}/claim`, referee.token)).status).toBe(200);
      expect((await call("POST", `/v1/referrals/bonuses/${bonus.id}/claim`, referee.token)).status).toBe(409);

      // The referrer's approved bonus can't be paid from the same USDG: the first claim already owes it.
      const referrerBonus = (await bonuses(referrer))[0];
      await call("POST", `/v1/team/referral-bonuses/${referrerBonus.id}/approve`, team.token);
      expect((await call("POST", `/v1/referrals/bonuses/${referrerBonus.id}/claim`, referrer.token)).body.error.code).toBe("bonus_budget_exhausted");
    });
  });

  // ---------- stuck funds (M-1, M-2) ----------

  describe("stuck funds", () => {
    test("USDG that reaches a job after it expired is refunded through cancel", async () => {
      const client = await newUser();
      const job = await createJob(client, "2");
      await db.query("UPDATE jobs SET status='expired' WHERE id=$1", [job.id]);
      sendUsdg(client.wallet, job.escrowAddress, usdg(2));
      const listed = await call("GET", "/v1/recoverable", client.token);
      expect(listed.body.data.find((i: any) => i.id === job.id)?.action).toBe("cancel");
      const cancel = await call("POST", `/v1/jobs/${job.id}/cancel`, client.token);
      expect(cancel.status).toBe(202);
      const settlement = (await db.query("SELECT outcome,amount_raw::text FROM job_settlements WHERE job_id=$1", [job.id])).rows[0];
      expect(settlement).toEqual({ outcome: "refund_client", amount_raw: usdg(2).toString() });
    });

    test("a batch closed before /fund returns its unrecorded deposit, once", async () => {
      const client = await newUser();
      const batch = await createBatch(client);
      sendUsdg(client.wallet, batch.escrowAddress, BigInt(batch.totalRaw));
      expect((await call("POST", `/v1/batches/${batch.id}/close`, client.token)).body.data.status).toBe("cancelled");
      expect((await call("POST", `/v1/batches/${batch.id}/fund`, client.token, { transactionHash: `0x${"2".repeat(64)}` })).status).toBe(409);

      const listed = (await call("GET", "/v1/recoverable", client.token)).body.data.find((i: any) => i.id === batch.id);
      expect(listed.amount).toBe(batch.total);
      const recovered = await call("POST", `/v1/escrows/${listed.escrowId}/recover`, client.token);
      expect(recovered.status).toBe(202);
      expect(recovered.body.data.amount).toBe(batch.total);
      const transfer = (await db.query("SELECT kind,recipient,amount_raw::text FROM escrow_transfers WHERE escrow_id=$1", [listed.escrowId])).rows;
      expect(transfer).toEqual([{ kind: "surplus_refund", recipient: client.wallet, amount_raw: batch.totalRaw }]);
      // The refund is still on its way, so the same USDG cannot be recovered twice.
      expect((await call("POST", `/v1/escrows/${listed.escrowId}/recover`, client.token)).body.error.code).toBe("nothing_to_recover");
    });

    test("recorded deposits backing live work are never recoverable; only the excess is", async () => {
      const client = await newUser();
      const batch = await createBatch(client);
      const hash = sendUsdg(client.wallet, batch.escrowAddress, BigInt(batch.totalRaw));
      expect((await call("POST", `/v1/batches/${batch.id}/fund`, client.token, { transactionHash: hash })).status).toBe(200);
      const escrowId = (await db.query("SELECT escrow_id FROM batches WHERE id=$1", [batch.id])).rows[0].escrow_id;
      expect((await call("POST", `/v1/escrows/${escrowId}/recover`, client.token)).body.error.code).toBe("nothing_to_recover");
      sendUsdg(client.wallet, batch.escrowAddress, usdg(0.3)); // an accidental extra transfer
      const recovered = await call("POST", `/v1/escrows/${escrowId}/recover`, client.token);
      expect(recovered.body.data.amount).toBe("0.3");
    });

    test("a transfer already returned by a recovery cannot be recorded as funding afterwards", async () => {
      const client = await newUser();
      const batch = await createBatch(client);
      const hash = sendUsdg(client.wallet, batch.escrowAddress, BigInt(batch.totalRaw));
      const escrowId = (await db.query("SELECT escrow_id FROM batches WHERE id=$1", [batch.id])).rows[0].escrow_id;
      expect((await call("POST", `/v1/escrows/${escrowId}/recover`, client.token)).status).toBe(202);
      chain.balances.set(batch.escrowAddress, 0n); // the refund was mined
      const fund = await call("POST", `/v1/batches/${batch.id}/fund`, client.token, { transactionHash: hash });
      expect(fund.status).toBe(409);
      expect(fund.body.error.code).toBe("funding_not_held");
      expect((await db.query("SELECT status FROM batches WHERE id=$1", [batch.id])).rows[0].status).toBe("awaiting_funding");
    });
  });

  // ---------- job surplus after settlement (M-3) and the recovery list (L-7) ----------

  describe("job surplus", () => {
    async function settledJob(client: User, amount = "1") {
      const job = await createJob(client, amount);
      const hash = sendUsdg(client.wallet, job.escrowAddress, usdg(Number(amount)));
      expect((await call("POST", `/v1/jobs/${job.id}/fund`, client.token, { transactionHash: hash })).status).toBe(200);
      return job;
    }
    async function finishPayout(jobId: string, recipient: string, escrowAddress: string, amountRaw: bigint) {
      await db.query("UPDATE jobs SET status='completed',settled_at=now() WHERE id=$1", [jobId]);
      await db.query(
        "INSERT INTO job_settlements (job_id,outcome,recipient,amount_raw,status,phase) VALUES ($1,'pay_doer',$2,$3,'complete','complete')",
        [jobId, recipient, amountRaw.toString()]);
      chain.balances.set(escrowAddress.toLowerCase(), (chain.balances.get(escrowAddress.toLowerCase()) ?? 0n) - amountRaw);
    }

    test("USDG sent to a job beyond its amount is returned once the payout finishes, exactly once", async () => {
      const client = await newUser();
      const worker = await newUser();
      const job = await settledJob(client);
      sendUsdg(client.wallet, job.escrowAddress, usdg(1)); // a double send
      // Not while the job is open: the extra waits until the payout is done.
      expect((await call("POST", `/v1/escrows/job/${job.id}/recover`, client.token)).body.error.code).toBe("job_not_settled");

      await finishPayout(job.id, worker.wallet, job.escrowAddress, usdg(1));
      const listed = (await call("GET", "/v1/recoverable", client.token)).body.data.find((i: any) => i.id === job.id);
      expect(listed).toMatchObject({ action: "recover_job", amount: "1" });
      expect((await call("POST", `/v1/escrows/job/${job.id}/recover`, (await newUser()).token)).status).toBe(404);

      const recovered = await call("POST", `/v1/escrows/job/${job.id}/recover`, client.token);
      expect(recovered.status).toBe(202);
      expect(recovered.body.data.amount).toBe("1");
      const escrow = (await db.query("SELECT id,kind,address FROM escrow_accounts WHERE job_id=$1", [job.id])).rows[0];
      expect(escrow).toMatchObject({ kind: "job", address: job.escrowAddress.toLowerCase() });
      const transfers = (await db.query("SELECT kind,recipient,amount_raw::text FROM escrow_transfers WHERE escrow_id=$1", [escrow.id])).rows;
      expect(transfers).toEqual([{ kind: "surplus_refund", recipient: client.wallet, amount_raw: usdg(1).toString() }]);
      // The refund is on its way: nothing more to recover, and the list (cleared after the recovery) agrees.
      expect((await call("POST", `/v1/escrows/job/${job.id}/recover`, client.token)).body.error.code).toBe("nothing_to_recover");
      expect((await call("GET", "/v1/recoverable", client.token)).body.data.find((i: any) => i.id === job.id)).toBeUndefined();
    });

    test("a settled job with nothing extra has nothing to recover", async () => {
      const client = await newUser();
      const job = await settledJob(client);
      await finishPayout(job.id, (await newUser()).wallet, job.escrowAddress, usdg(1));
      expect((await call("GET", "/v1/recoverable", client.token)).body.data.find((i: any) => i.id === job.id)).toBeUndefined();
      expect((await call("POST", `/v1/escrows/job/${job.id}/recover`, client.token)).body.error.code).toBe("nothing_to_recover");
    });

    test("the recoverable list is cached briefly, so repeat calls don't re-read the chain", async () => {
      const client = await newUser();
      const batch = await createBatch(client);
      await call("POST", `/v1/batches/${batch.id}/close`, client.token);
      const { publicClient } = await import("../../src/escrow.js");
      const first = await call("GET", "/v1/recoverable", client.token);
      expect(first.body.data).toEqual([]);
      sendUsdg(client.wallet, batch.escrowAddress, usdg(0.5));
      const reads = (publicClient.readContract as any).mock.calls.length;
      const second = await call("GET", "/v1/recoverable", client.token);
      expect(second.body.data).toEqual([]); // served from the 30 s cache
      expect((publicClient.readContract as any).mock.calls.length).toBe(reads);
    });
  });

  // ---------- failed payout retries (L-5) ----------

  test("a failed payout goes back to pending through a logged team retry", async () => {
    const team = await teamUser();
    const client = await newUser();
    const batch = await createBatch(client);
    const escrowId = (await db.query("SELECT escrow_id FROM batches WHERE id=$1", [batch.id])).rows[0].escrow_id;
    const transfer = (await db.query(
      `INSERT INTO escrow_transfers (escrow_id,kind,ref_id,recipient,amount_raw,status,nonce,signed_tx,tx_hash,error)
       VALUES ($1,'batch_refund',$2,$3,100000,'failed',0,'0x00','0x${"3".repeat(64)}','reverted') RETURNING id`,
      [escrowId, batch.id, client.wallet])).rows[0].id;
    const failed = await call("GET", "/v1/team/payouts/failed", team.token);
    expect(failed.body.data.map((t: any) => t.id)).toContain(transfer);
    expect((await call("POST", `/v1/team/payouts/${transfer}/retry`, team.token)).status).toBe(200);
    const row = (await db.query("SELECT status,signed_tx FROM escrow_transfers WHERE id=$1", [transfer])).rows[0];
    expect(row.signed_tx).toBeNull();
    expect((await db.query("SELECT count(*)::int AS n FROM escrow_transfer_retries WHERE transfer_id=$1", [transfer])).rows[0].n).toBe(1);
    expect((await call("POST", `/v1/team/payouts/${transfer}/retry`, (await newUser()).token)).status).toBe(403);
  });
  test("a reverted job payout stops in a failed state and resumes through a logged team retry", async () => {
    const team = await teamUser();
    const client = await newUser();
    const job = await createJob(client, "1");
    await db.query("UPDATE jobs SET status='settlement_pending' WHERE id=$1", [job.id]);
    const settlement = (await db.query(
      `INSERT INTO job_settlements (job_id,outcome,recipient,amount_raw,status,phase,payout_nonce,payout_signed_tx,payout_tx_hash,error,attempts)
       VALUES ($1,'refund_client',$2,1000000,'failed','payout',0,'0x00','0x${"4".repeat(64)}','Transaction reverted',3) RETURNING id`,
      [job.id, client.wallet])).rows[0].id;
    // The keeper leaves it alone, and both parties see why.
    const { reconcileSettlements } = await import("../../src/settlement.js");
    await reconcileSettlements();
    expect((await db.query("SELECT status FROM job_settlements WHERE id=$1", [settlement])).rows[0].status).toBe("failed");
    expect((await call("GET", `/v1/jobs/${job.id}`, client.token)).body.data.payout).toMatchObject({ failed: true });
    expect((await call("GET", "/health/ops")).body.data.payoutsFailed).toBeGreaterThanOrEqual(1);

    const listed = await call("GET", "/v1/team/payouts/failed", team.token);
    expect(listed.body.data.find((p: any) => p.id === settlement)).toMatchObject({ kind: "job_refund", escrowKind: "job" });
    expect((await call("POST", `/v1/team/payouts/${settlement}/retry`, client.token)).status).toBe(403);
    expect((await call("POST", `/v1/team/payouts/${settlement}/retry`, team.token)).status).toBe(200);
    const row = (await db.query("SELECT status,payout_signed_tx,payout_nonce FROM job_settlements WHERE id=$1", [settlement])).rows[0];
    expect(row.payout_signed_tx).toBeNull();
    expect(row.payout_nonce).toBeNull();
    expect(["pending", "failed"]).toContain(row.status); // the retry runs at once against the offline test chain
    const retries = await db.query("SELECT failed_phase FROM job_settlement_retries WHERE settlement_id=$1", [settlement]);
    expect(retries.rows).toEqual([{ failed_phase: "payout" }]);
    expect((await call("POST", `/v1/team/payouts/${settlement}/retry`, team.token)).status).toBe(409);
  });
});
