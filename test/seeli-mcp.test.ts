import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);

const PAID_KEY = "sk_seeli_mock_paid_key_1234567890abcdef1234567890";
const UNPAID_KEY = "sk_seeli_mock_unpaid_key_1234567890abcdef123456";
const LOW_BALANCE_KEY = "sk_seeli_mock_lowbal_key_1234567890abcdef123456";
const INVALID_KEY = "sk_seeli_mock_invalid_key_000000000000000000000";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_IDEMPOTENCY_REGEX = /^[a-zA-Z0-9-]{16,100}$/;

// Minimal valid 1x1 PNG bytes
const SAMPLE_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000d49444154789c6360f8cf0000000301010018dd8db00000000049454e44ae426082",
  "hex",
);
const SAMPLE_MP3 = Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x0aFAKE_MP3_AUDIO");
const SAMPLE_SRT = Buffer.from("1\n00:00:00,000 --> 00:00:02,500\nMeet Seeli.\n");
const SAMPLE_VTT = Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:02.500\nMeet Seeli.\n");
const SAMPLE_MP4 = Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomFAKE_MP4");

const CLI_PATH = resolve(process.cwd(), "dist/cli.js");

interface MockState {
  mcpPolls: Map<string, number>;
  restImagePolls: Map<string, number>;
  restVideoPolls: Map<string, number>;
  uploadedAssets: Array<{ id: string; query: string; contentType: string; size: number }>;
  imageQuotes: Array<Record<string, unknown>>;
  videoQuotes: Array<Record<string, unknown>>;
  videoSubmissions: Array<Record<string, unknown>>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolvePromise(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function startMockSeeliServer() {
  const state: MockState = {
    mcpPolls: new Map(),
    restImagePolls: new Map(),
    restVideoPolls: new Map(),
    uploadedAssets: [],
    imageQuotes: [],
    videoQuotes: [],
    videoSubmissions: [],
  };

  let baseUrl = "";

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;

    const requireValidAuth = (): boolean => {
      if (!token || token === INVALID_KEY) {
        sendJson(res, 401, { error: "invalid_api_key" });
        return false;
      }
      return true;
    };

    // 1. Signed media downloads (auth-free)
    if (req.method === "GET" && url.pathname.startsWith("/api/mcp/media/")) {
      const kind = url.pathname.split("/").pop();
      if (kind === "image.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(SAMPLE_PNG);
        return;
      }
      if (kind === "voice.mp3") {
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
        res.end(SAMPLE_MP3);
        return;
      }
      if (kind === "voice.srt") {
        res.writeHead(200, { "Content-Type": "application/x-subrip" });
        res.end(SAMPLE_SRT);
        return;
      }
      if (kind === "voice.vtt") {
        res.writeHead(200, { "Content-Type": "text/vtt" });
        res.end(SAMPLE_VTT);
        return;
      }
      if (kind === "clip.mp4") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(SAMPLE_MP4);
        return;
      }
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    // 2. POST /api/assets?mode=edit[&model=...]
    if (req.method === "POST" && url.pathname === "/api/assets") {
      if (!requireValidAuth()) return;
      assert.equal(url.searchParams.get("mode"), "edit");
      const raw = await readBody(req);
      assert.ok(raw.includes(Buffer.from("name=\"file\"")), "multipart must contain file field");
      assert.ok(raw.includes(SAMPLE_PNG), "multipart must contain PNG bytes");
      const assetId = `11111111-2222-4333-8444-${String(state.uploadedAssets.length + 1).padStart(12, "0")}`;
      state.uploadedAssets.push({
        id: assetId,
        query: url.search,
        contentType: String(req.headers["content-type"] ?? ""),
        size: raw.length,
      });
      sendJson(res, 201, {
        id: assetId,
        mime: "image/png",
        width: 1,
        height: 1,
        expiresAt: Date.now() + 86_400_000,
      });
      return;
    }

    // 3. GET /api/assets/:id (requires Bearer auth)
    if (req.method === "GET" && url.pathname.startsWith("/api/assets/")) {
      if (!requireValidAuth()) return;
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(SAMPLE_PNG);
      return;
    }

    // 4. POST /api/quotes
    if (req.method === "POST" && url.pathname === "/api/quotes") {
      if (!requireValidAuth()) return;
      const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
      state.imageQuotes.push(body);
      assert.equal(body.mode, "edit");
      assert.ok(typeof body.assetId === "string" && body.assetId.length > 0);
      sendJson(res, 201, {
        id: "22222222-2222-4333-8444-000000000001",
        credits: body.model === "nano-banana-3" ? 12 : 10,
        expiresAt: Date.now() + 300_000,
        model: body.model === "nano-banana-3" ? "Nano Banana 3" : "Seedream 5.5",
        trial: false,
        resolution: body.resolution ?? "1K",
        referenceCount: 1,
        transparent: Boolean(body.transparent),
      });
      return;
    }

    // 5. POST /api/tasks
    if (req.method === "POST" && url.pathname === "/api/tasks") {
      if (!requireValidAuth()) return;
      if (token === UNPAID_KEY) {
        sendJson(res, 402, {
          error: "paid_pack_required",
          pricingInfoUrl: "https://seeli.ai/pricing",
        });
        return;
      }
      const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
      assert.ok(typeof body.quoteId === "string");
      assert.ok(
        typeof body.idempotencyKey === "string" &&
          IMAGE_IDEMPOTENCY_REGEX.test(body.idempotencyKey),
        "idempotencyKey must match Seeli regex",
      );
      const taskId = "33333333-2222-4333-8444-000000000001";
      state.restImagePolls.set(taskId, 0);
      sendJson(res, 202, { id: taskId });
      return;
    }

    // 6. GET /api/tasks/:id
    if (req.method === "GET" && url.pathname.startsWith("/api/tasks/")) {
      if (!requireValidAuth()) return;
      const taskId = url.pathname.split("/").pop()!;
      const count = (state.restImagePolls.get(taskId) ?? 0) + 1;
      state.restImagePolls.set(taskId, count);
      if (count < 2) {
        sendJson(res, 200, {
          id: taskId,
          mode: "edit",
          model: "Nano Banana 3",
          status: "generating",
          credits: 12,
          quotedCredits: 12,
          refundedCredits: 0,
          outputs: [],
        });
        return;
      }
      sendJson(res, 200, {
        id: taskId,
        mode: "edit",
        model: "Nano Banana 3",
        status: "completed",
        credits: 12,
        quotedCredits: 12,
        refundedCredits: 0,
        outputs: [
          {
            id: "44444444-2222-4333-8444-000000000001",
            mime: "image/png",
            width: 1024,
            height: 1024,
            position: 0,
          },
        ],
      });
      return;
    }

    // 7. POST /api/creative-videos/quotes
    if (req.method === "POST" && url.pathname === "/api/creative-videos/quotes") {
      if (!requireValidAuth()) return;
      const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
      state.videoQuotes.push(body);
      assert.ok(typeof body.assetId === "string" && body.assetId.length > 0);
      sendJson(res, 201, {
        id: "55555555-2222-4333-8444-000000000001",
        credits: 100,
        expiresAt: Date.now() + 300_000,
        model: "Seedance 2.6 Flash",
        tier: body.tier,
        seconds: body.seconds,
        resolution: body.resolution,
        generateAudio: body.generateAudio,
        hasLastFrame: false,
        referenceAssetCount: 0,
      });
      return;
    }

    // 8. POST /api/creative-videos
    if (req.method === "POST" && url.pathname === "/api/creative-videos") {
      if (!requireValidAuth()) return;
      if (token === UNPAID_KEY) {
        sendJson(res, 402, { error: "paid_pack_required" });
        return;
      }
      const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
      state.videoSubmissions.push(body);
      assert.ok(typeof body.quoteId === "string" && UUID_REGEX.test(body.quoteId));
      assert.ok(
        typeof body.requestKey === "string" && UUID_REGEX.test(body.requestKey),
        `requestKey must be a strict UUID, got ${String(body.requestKey)}`,
      );
      const jobId = "66666666-2222-4333-8444-000000000001";
      state.restVideoPolls.set(jobId, 0);
      sendJson(res, 202, { id: jobId });
      return;
    }

    // 9. GET /api/creative-videos/:id/file
    if (
      req.method === "GET" &&
      url.pathname.startsWith("/api/creative-videos/") &&
      url.pathname.endsWith("/file")
    ) {
      if (!requireValidAuth()) return;
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(SAMPLE_MP4);
      return;
    }

    // 10. GET /api/creative-videos/:id
    if (req.method === "GET" && url.pathname.startsWith("/api/creative-videos/")) {
      if (!requireValidAuth()) return;
      const jobId = url.pathname.split("/").pop()!;
      const count = (state.restVideoPolls.get(jobId) ?? 0) + 1;
      state.restVideoPolls.set(jobId, count);
      if (count < 2) {
        sendJson(res, 200, {
          id: jobId,
          tier: "seedance26-flash",
          model: "Seedance 2.6 Flash",
          resolution: "720p",
          seconds: 5,
          status: "generating",
          credits: 100,
        });
        return;
      }
      sendJson(res, 200, {
        id: jobId,
        tier: "seedance26-flash",
        model: "Seedance 2.6 Flash",
        resolution: "720p",
        seconds: 5,
        status: "completed",
        credits: 100,
        download: `/api/creative-videos/${jobId}/file?v=123456789abc`,
      });
      return;
    }

    // 11. POST /mcp (Remote Streamable HTTP MCP)
    if (req.method === "POST" && url.pathname === "/mcp") {
      if (token === INVALID_KEY) {
        sendJson(res, 401, { error: "invalid_api_key" });
        return;
      }

      const rpc = JSON.parse((await readBody(req)).toString("utf8")) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };

      const toolName = rpc.params?.name;
      const args = rpc.params?.arguments ?? {};

      if (toolName === "seeli_quote_and_balance") {
        const mode = typeof args.mode === "string" ? args.mode : undefined;
        const durationSeconds =
          typeof args.durationSeconds === "number" ? args.durationSeconds : undefined;
        const resolution = typeof args.resolution === "string" ? args.resolution : undefined;
        const structured: Record<string, unknown> = {
          authenticated: Boolean(token),
          pricingInfoUrl: "https://seeli.ai/pricing",
          ...(mode ? { mode } : {}),
          ...(mode === "happywan" ? { model: "HappyWan (45s)", requiredCredits: 100 } : {}),
          ...(mode === "nano-banana-3" ? { model: "Nano Banana 3", requiredCredits: 12 } : {}),
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
          ...(resolution ? { resolution } : {}),
        };
        if (token === PAID_KEY) {
          structured.availableCredits = 1500;
          structured.reservedCredits = 0;
          structured.paidPackEligible = true;
        } else if (token === UNPAID_KEY) {
          structured.availableCredits = 100;
          structured.reservedCredits = 0;
          structured.paidPackEligible = false;
        } else if (token === LOW_BALANCE_KEY) {
          structured.availableCredits = 5;
          structured.reservedCredits = 0;
          structured.paidPackEligible = true;
        }

        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: structured,
            content: [{ type: "text", text: JSON.stringify(structured) }],
          },
        });
        return;
      }

      if (!token) {
        sendJson(res, 401, { error: "invalid_api_key" });
        return;
      }

      // Paid-tool guards
      const paidTools = new Set([
        "seeli_generate_image",
        "seeli_generate_speech_tts",
        "seeli_generate_video",
      ]);

      if (toolName && paidTools.has(toolName)) {
        if (token === UNPAID_KEY) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    code: "paid_pack_required",
                    message: "A paid credit pack is required for static API key generation.",
                    pricingInfoUrl: "https://seeli.ai/pricing",
                  }),
                },
              ],
            },
          });
          return;
        }
        if (token === LOW_BALANCE_KEY) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                insufficientCredits: true,
                requiredCredits: 100,
                availableCredits: 5,
                pricingInfoUrl: "https://seeli.ai/pricing",
              },
              content: [{ type: "text", text: "Insufficient credits" }],
            },
          });
          return;
        }
      }

      if (toolName === "seeli_generate_image") {
        const jobId = "img-job-001";
        state.mcpPolls.set(`image_task:${jobId}`, 0);
        const structured = {
          jobKind: "image_task",
          jobId,
          status: "queued",
          model: args.model === "nano-banana-3" ? "Nano Banana 3" : "Seedream 5.5",
          mode: String(args.resolution ?? "1K"),
          creditsReserved: args.model === "nano-banana-3" ? 12 : 8,
        };
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: structured,
            content: [{ type: "text", text: JSON.stringify(structured) }],
          },
        });
        return;
      }

      if (toolName === "seeli_generate_speech_tts") {
        const structured = {
          jobKind: "speech_tts",
          jobId: "tts-job-001",
          mode: String(args.format ?? "mp3"),
          model: "Seed-TTS 3.0",
          status: "completed",
          creditsCharged: 5,
        };
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: structured,
            _meta: {
              audioUrl: `${baseUrl}/api/mcp/media/voice.mp3`,
              srtUrl: `${baseUrl}/api/mcp/media/voice.srt`,
              vttUrl: `${baseUrl}/api/mcp/media/voice.vtt`,
            },
            content: [{ type: "text", text: JSON.stringify(structured) }],
          },
        });
        return;
      }

      if (toolName === "seeli_generate_video") {
        const jobId = "vid-job-001";
        state.mcpPolls.set(`video_generate:${jobId}`, 0);
        const structured = {
          jobKind: "video_generate",
          jobId,
          status: "queued",
          model: args.model === "happywan" ? "HappyWan (45s)" : "Seedance 2.6 Flash",
          mode: String(args.resolution ?? "720p"),
          durationSeconds: Number(args.durationSeconds ?? 5),
          creditsReserved: 100,
        };
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: structured,
            content: [{ type: "text", text: JSON.stringify(structured) }],
          },
        });
        return;
      }

      if (toolName === "seeli_plan_video_ad") {
        const jobId = "plan-job-001";
        state.mcpPolls.set(`director_plan:${jobId}`, 0);
        const structured = {
          jobId,
          jobKind: "director_plan",
          workspaceId: "ws-001",
          status: "queued",
          creditsCharged: 0,
        };
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: structured,
            content: [{ type: "text", text: JSON.stringify(structured) }],
          },
        });
        return;
      }

      if (toolName === "seeli_get_job_status") {
        const jobId = String(args.jobId ?? "");
        const jobKind = String(args.jobKind ?? "");
        const key = `${jobKind}:${jobId}`;
        const count = (state.mcpPolls.get(key) ?? 0) + 1;
        state.mcpPolls.set(key, count);

        if (jobId === "ready-image-job" && jobKind === "image_task") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                jobKind: "image_task",
                jobId,
                status: "completed",
                model: "Nano Banana 3",
                mode: "2K",
                creditsCharged: 25,
              },
              _meta: { imageUrl: `${baseUrl}/api/mcp/media/image.png` },
              content: [{ type: "text", text: "completed" }],
            },
          });
          return;
        }

        if (count < 2) {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                jobKind,
                jobId,
                status: "generating",
              },
              content: [{ type: "text", text: "generating" }],
            },
          });
          return;
        }

        if (jobKind === "image_task") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                jobKind,
                jobId,
                status: "completed",
                model: "Nano Banana 3",
                mode: "1K",
                creditsCharged: 12,
              },
              _meta: { imageUrl: `${baseUrl}/api/mcp/media/image.png` },
              content: [{ type: "text", text: "completed" }],
            },
          });
          return;
        }

        if (jobKind === "video_generate") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                jobKind,
                jobId,
                status: "completed",
                model: "Seedance 2.6 Flash",
                mode: "720p",
                durationSeconds: 5,
                creditsCharged: 100,
              },
              _meta: { videoUrl: `${baseUrl}/api/mcp/media/clip.mp4` },
              content: [{ type: "text", text: "completed" }],
            },
          });
          return;
        }

        if (jobKind === "director_plan") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                jobKind,
                jobId,
                workspaceId: "ws-001",
                workspaceUrl: "https://seeli.ai/app?workspace=ws-001",
                status: "completed",
                creditsCharged: 0,
                estimatedCredits: 200,
                shots: [
                  {
                    number: 1,
                    durationSeconds: 5,
                    summary: "Macro espresso pour opening shot",
                    model: "seedance26-flash",
                    resolution: "720p",
                    estimatedCredits: 100,
                  },
                ],
              },
              content: [{ type: "text", text: "completed" }],
            },
          });
          return;
        }
      }

      sendJson(res, 404, { error: "unknown_tool" });
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  });

  return {
    state,
    start: () =>
      new Promise<string>((resolvePromise) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          assert.ok(addr && typeof addr === "object");
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolvePromise(baseUrl);
        });
      }),
    stop: () =>
      new Promise<void>((resolvePromise, reject) => {
        server.close((err) => (err ? reject(err) : resolvePromise()));
      }),
  };
}

async function withStdioMcpClient(
  env: Record<string, string | undefined>,
  fn: (client: Client) => Promise<void>,
) {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "SEELI_API_KEY" && k !== "SEELI_BASE_URL") {
      cleanEnv[k] = v;
    }
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI_PATH],
    env: cleanEnv,
    stderr: "pipe",
  });

  const client = new Client({ name: "seeli-mcp-test-client", version: "0.1.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

function parseToolText(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text?: string }>;
  assert.ok(Array.isArray(content) && content.length > 0);
  const first = content[0];
  assert.equal(first.type, "text");
  return JSON.parse(first.text ?? "{}") as Record<string, unknown>;
}

describe("seeli-mcp stdio MCP server & CLI integration tests (Mock HTTP Server)", () => {
  const mock = startMockSeeliServer();
  let baseUrl = "";
  let tempDir = "";
  let refImagePath = "";

  before(async () => {
    baseUrl = await mock.start();
    tempDir = await mkdtemp(join(tmpdir(), "seeli-mcp-test-"));
    refImagePath = join(tempDir, "reference.png");
    await writeFile(refImagePath, SAMPLE_PNG);
  });

  after(async () => {
    await mock.stop();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("initializes over stdio JSON-RPC, lists all 6 tools, and supports anonymous 0-credit quote", async () => {
    await withStdioMcpClient(
      { SEELI_BASE_URL: baseUrl, SEELI_POLL_INTERVAL_MS: "15" },
      async (client) => {
        const listed = await client.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          "seeli_generate_image",
          "seeli_generate_speech_tts",
          "seeli_generate_video",
          "seeli_get_job_status",
          "seeli_plan_video_ad",
          "seeli_quote_and_balance",
        ]);

        const quoteRes = await client.callTool({
          name: "seeli_quote_and_balance",
          arguments: { mode: "happywan", durationSeconds: 5, resolution: "720p" },
        });
        assert.notEqual(quoteRes.isError, true);
        const data = parseToolText(quoteRes);
        assert.equal(data.authenticated, false);
        assert.equal(data.model, "HappyWan (45s)");
        assert.equal(data.requiredCredits, 100);
      },
    );
  });

  it("runs all 6 MCP tools end-to-end including local reference upload and output file saving", async () => {
    await withStdioMcpClient(
      {
        SEELI_BASE_URL: baseUrl,
        SEELI_API_KEY: PAID_KEY,
        SEELI_POLL_INTERVAL_MS: "15",
      },
      async (client) => {
        // 1. Authenticated quote & balance
        const balRes = await client.callTool({
          name: "seeli_quote_and_balance",
          arguments: { mode: "nano-banana-3", resolution: "1K" },
        });
        const balData = parseToolText(balRes);
        assert.equal(balData.authenticated, true);
        assert.equal(balData.availableCredits, 1500);
        assert.equal(balData.paidPackEligible, true);
        assert.equal(balData.requiredCredits, 12);

        // 2a. Text-to-image -> poll -> save PNG
        const t2iOut = join(tempDir, "nested", "t2i.png");
        const t2iRes = await client.callTool({
          name: "seeli_generate_image",
          arguments: {
            prompt: "Amber glass serum bottle on transparent background",
            model: "nano-banana-3",
            resolution: "1K",
            transparent: true,
            output_path: t2iOut,
          },
        });
        assert.notEqual(t2iRes.isError, true);
        const t2iData = parseToolText(t2iRes);
        assert.equal(t2iData.status, "completed");
        assert.deepEqual(await readFile(t2iOut), SAMPLE_PNG);

        // 2b. Image edit with local reference_image_path -> upload /api/assets -> /api/quotes -> /api/tasks -> save PNG
        const editOut = join(tempDir, "edited.png");
        const editRes = await client.callTool({
          name: "seeli_generate_image",
          arguments: {
            prompt: "Replace background with warm sunlit studio desk",
            model: "nano-banana-3",
            resolution: "1K",
            transparent: true,
            reference_image_path: refImagePath,
            output_path: editOut,
            requestKey: "short-key",
          },
        });
        assert.notEqual(editRes.isError, true);
        const editData = parseToolText(editRes);
        assert.equal(editData.status, "completed");
        assert.ok(typeof editData.referenceAssetId === "string");
        assert.deepEqual(await readFile(editOut), SAMPLE_PNG);
        assert.ok(
          mock.state.uploadedAssets.some((a) => a.query.includes("mode=edit") && a.query.includes("model=nano-banana-3")),
        );

        // 3. Seed-TTS 3.0 -> saves MP3 + SRT
        const audioOut = join(tempDir, "voice.mp3");
        const srtOut = join(tempDir, "voice.srt");
        const ttsRes = await client.callTool({
          name: "seeli_generate_speech_tts",
          arguments: {
            text: "Meet Seeli: one credit wallet for video, images, and audio.",
            speaker: "en_female_commercial_warm",
            output_path: audioOut,
            subtitle_path: srtOut,
          },
        });
        assert.notEqual(ttsRes.isError, true);
        const ttsData = parseToolText(ttsRes);
        assert.equal(ttsData.status, "completed");
        assert.equal(ttsData.creditsCharged, 5);
        assert.deepEqual(await readFile(audioOut), SAMPLE_MP3);
        assert.deepEqual(await readFile(srtOut), SAMPLE_SRT);

        // 4. Video generation with local first-frame reference_image_path -> upload -> /api/creative-videos -> save MP4
        const videoOut = join(tempDir, "clip.mp4");
        const videoRes = await client.callTool({
          name: "seeli_generate_video",
          arguments: {
            prompt: "Slow macro dolly across warm ceramic pour-over dripper",
            model: "seedance26-flash",
            durationSeconds: 5,
            resolution: "720p",
            reference_image_path: refImagePath,
            output_path: videoOut,
            wait: true,
            requestKey: "non-uuid-idempotency-seed",
          },
        });
        assert.notEqual(videoRes.isError, true);
        const videoData = parseToolText(videoRes);
        assert.equal(videoData.status, "completed");
        assert.ok(typeof videoData.referenceAssetId === "string");
        assert.deepEqual(await readFile(videoOut), SAMPLE_MP4);
        assert.equal(mock.state.videoSubmissions.length, 1);

        // 5. 0-credit storyboard planning
        const planRes = await client.callTool({
          name: "seeli_plan_video_ad",
          arguments: {
            brief: "15s coffee dripper launch video for DTC storefront",
            language: "en",
          },
        });
        assert.notEqual(planRes.isError, true);
        const planData = parseToolText(planRes);
        assert.equal(planData.status, "completed");
        assert.equal(planData.creditsCharged, 0);
        assert.ok(Array.isArray(planData.shots) && planData.shots.length === 1);

        // 6. Job status + one-click download to disk
        const statusOut = join(tempDir, "downloaded-by-status.png");
        const statusRes = await client.callTool({
          name: "seeli_get_job_status",
          arguments: {
            jobId: "ready-image-job",
            jobKind: "image_task",
            output_path: statusOut,
          },
        });
        assert.notEqual(statusRes.isError, true);
        const statusData = parseToolText(statusRes);
        assert.equal(statusData.status, "completed");
        assert.deepEqual(await readFile(statusOut), SAMPLE_PNG);
      },
    );
  });

  it("returns friendly actionable errors for 402 paid_pack_required, insufficient_credits, and 401 invalid_api_key", async () => {
    // 1. Unpaid key -> paid_pack_required on paid tool, but 0-credit plan still works!
    await withStdioMcpClient(
      {
        SEELI_BASE_URL: baseUrl,
        SEELI_API_KEY: UNPAID_KEY,
        SEELI_POLL_INTERVAL_MS: "15",
      },
      async (client) => {
        const paidErr = await client.callTool({
          name: "seeli_generate_image",
          arguments: { prompt: "Minimal studio product photo" },
        });
        assert.equal(paidErr.isError, true);
        const errData = parseToolText(paidErr);
        assert.equal(errData.error, "paid_pack_required");
        assert.match(String(errData.message), /\$19\.90/);
        assert.match(String(errData.message), /https:\/\/seeli\.ai\/pricing/);
        assert.match(String(errData.message), /https:\/\/seeli\.ai\/account/);
        assert.match(String(errData.message), /0-credit/);

        const planOk = await client.callTool({
          name: "seeli_plan_video_ad",
          arguments: { brief: "Free storyboard on unpaid account" },
        });
        assert.notEqual(planOk.isError, true);
      },
    );

    // 2. Low-balance key -> insufficient_credits
    await withStdioMcpClient(
      {
        SEELI_BASE_URL: baseUrl,
        SEELI_API_KEY: LOW_BALANCE_KEY,
        SEELI_POLL_INTERVAL_MS: "15",
      },
      async (client) => {
        const lowErr = await client.callTool({
          name: "seeli_generate_video",
          arguments: { prompt: "Sunrise over ocean cliffs", model: "happywan" },
        });
        assert.equal(lowErr.isError, true);
        const errData = parseToolText(lowErr);
        assert.equal(errData.error, "insufficient_credits");
        assert.equal(errData.requiredCredits, 100);
        assert.equal(errData.availableCredits, 5);
        assert.match(String(errData.message), /https:\/\/seeli\.ai\/pricing/);
      },
    );

    // 3. Invalid key -> 401 invalid_api_key
    await withStdioMcpClient(
      {
        SEELI_BASE_URL: baseUrl,
        SEELI_API_KEY: INVALID_KEY,
        SEELI_POLL_INTERVAL_MS: "15",
      },
      async (client) => {
        const authErr = await client.callTool({
          name: "seeli_quote_and_balance",
          arguments: { mode: "happywan" },
        });
        assert.equal(authErr.isError, true);
        const errData = parseToolText(authErr);
        assert.equal(errData.error, "invalid_api_key");
        assert.match(String(errData.message), /https:\/\/seeli\.ai\/account/);
      },
    );
  });

  it("executes all CLI subcommands (quote, balance, image, tts, video, config) cleanly", async () => {
    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      SEELI_BASE_URL: baseUrl,
      SEELI_POLL_INTERVAL_MS: "15",
    };
    delete cliEnv.SEELI_API_KEY;

    // 1. Anonymous quote
    const quoteRes = await execFileAsync(
      process.execPath,
      [CLI_PATH, "quote", "--mode", "happywan", "--seconds", "5", "--resolution", "720p", "--json"],
      { env: cliEnv },
    );
    const quoteJson = JSON.parse(quoteRes.stdout);
    assert.equal(quoteJson.authenticated, false);
    assert.equal(quoteJson.requiredCredits, 100);

    // 2. Balance with paid key
    const paidEnv = { ...cliEnv, SEELI_API_KEY: PAID_KEY };
    const balRes = await execFileAsync(
      process.execPath,
      [CLI_PATH, "balance", "--json"],
      { env: paidEnv },
    );
    const balJson = JSON.parse(balRes.stdout);
    assert.equal(balJson.availableCredits, 1500);
    assert.equal(balJson.paidPackEligible, true);

    // 3. CLI image with --ref and --out
    const cliImgOut = join(tempDir, "cli-image.png");
    const imgRes = await execFileAsync(
      process.execPath,
      [
        CLI_PATH,
        "image",
        "--prompt",
        "Studio product render",
        "--model",
        "nano-banana-3",
        "--resolution",
        "1K",
        "--transparent",
        "--ref",
        refImagePath,
        "--out",
        cliImgOut,
        "--json",
      ],
      { env: paidEnv },
    );
    const imgJson = JSON.parse(imgRes.stdout);
    assert.equal(imgJson.status, "completed");
    assert.deepEqual(await readFile(cliImgOut), SAMPLE_PNG);

    // 4. CLI tts with --out and --vtt
    const cliVoiceOut = join(tempDir, "cli-voice.mp3");
    const cliVttOut = join(tempDir, "cli-voice.vtt");
    const ttsRes = await execFileAsync(
      process.execPath,
      [
        CLI_PATH,
        "tts",
        "--text",
        "Hello from Seeli CLI",
        "--out",
        cliVoiceOut,
        "--vtt",
        cliVttOut,
        "--json",
      ],
      { env: paidEnv },
    );
    const ttsJson = JSON.parse(ttsRes.stdout);
    assert.equal(ttsJson.creditsCharged, 5);
    assert.deepEqual(await readFile(cliVoiceOut), SAMPLE_MP3);
    assert.deepEqual(await readFile(cliVttOut), SAMPLE_VTT);

    // 5. CLI video with --out
    const cliVidOut = join(tempDir, "cli-clip.mp4");
    const vidRes = await execFileAsync(
      process.execPath,
      [
        CLI_PATH,
        "video",
        "--prompt",
        "Golden hour espresso pour",
        "--tier",
        "seedance26-flash",
        "--seconds",
        "5",
        "--resolution",
        "720p",
        "--out",
        cliVidOut,
        "--json",
      ],
      { env: paidEnv },
    );
    const vidJson = JSON.parse(vidRes.stdout);
    assert.equal(vidJson.status, "completed");
    assert.deepEqual(await readFile(cliVidOut), SAMPLE_MP4);

    // 6. CLI config snippets
    for (const target of ["claude", "cursor", "codex", "chatgpt"] as const) {
      const cfg = await execFileAsync(
        process.execPath,
        [CLI_PATH, "config", "--client", target],
        { env: cliEnv },
      );
      assert.ok(cfg.stdout.includes("seeli"), `config for ${target} should mention seeli`);
    }

    // 7. CLI friendly error on unpaid key
    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          [CLI_PATH, "image", "--prompt", "Unpaid test"],
          { env: { ...cliEnv, SEELI_API_KEY: UNPAID_KEY } },
        ),
      (err: Error & { stderr?: string; code?: number }) => {
        assert.equal(err.code, 1);
        assert.match(err.stderr ?? "", /paid_pack_required/);
        assert.match(err.stderr ?? "", /https:\/\/seeli\.ai\/pricing/);
        return true;
      },
    );
  });
});
