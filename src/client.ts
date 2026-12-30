import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { createFriendlySeeliError, SeeliApiError } from "./errors.js";
import {
  DEFAULT_BASE_URL,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  type GenerateImageInput,
  type GenerateSpeechTtsInput,
  type GenerateVideoInput,
  type GetJobStatusInput,
  type ImageModel,
  type JobKind,
  type JobMediaUrls,
  type PlanVideoAdInput,
  type QuoteAndBalanceInput,
  type QuoteAndBalanceResult,
  type SavedArtifactInfo,
  type SeeliClientOptions,
  type SeeliJobResult,
  type StoryboardShot,
  type UploadedAsset,
} from "./types.js";

const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled"]);
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_IDEMPOTENCY_REGEX = /^[a-zA-Z0-9-]{16,100}$/;

interface RemoteMcpCallResult {
  structuredContent: Record<string, unknown>;
  meta: Record<string, unknown>;
  text?: string;
}

export class SeeliClient {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly pollIntervalMs: number;
  readonly defaultTimeoutSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private rpcId = 1;

  constructor(options: SeeliClientOptions = {}) {
    const rawBaseUrl = options.baseUrl ?? process.env.SEELI_BASE_URL ?? DEFAULT_BASE_URL;
    this.baseUrl = rawBaseUrl.replace(/\/+$/, "");
    const rawKey = options.apiKey ?? process.env.SEELI_API_KEY;
    this.apiKey = rawKey && rawKey.trim() ? rawKey.trim() : undefined;
    const envPoll = process.env.SEELI_POLL_INTERVAL_MS
      ? Number(process.env.SEELI_POLL_INTERVAL_MS)
      : undefined;
    this.pollIntervalMs =
      options.pollIntervalMs ??
      (envPoll !== undefined && Number.isFinite(envPoll) && envPoll >= 10
        ? envPoll
        : 2500);
    this.defaultTimeoutSeconds = options.defaultTimeoutSeconds ?? 180;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async quoteAndBalance(
    input: QuoteAndBalanceInput = {},
  ): Promise<QuoteAndBalanceResult> {
    const args: Record<string, unknown> = {};
    if (input.mode !== undefined) args.mode = input.mode;
    if (input.durationSeconds !== undefined) args.durationSeconds = input.durationSeconds;
    if (input.resolution !== undefined) args.resolution = input.resolution;
    if (input.referenceCount !== undefined) args.referenceCount = input.referenceCount;

    const { structuredContent } = await this.callRemoteMcpTool(
      "seeli_quote_and_balance",
      args,
      { requireAuth: false },
    );

    return {
      authenticated: Boolean(structuredContent.authenticated),
      ...(typeof structuredContent.mode === "string"
        ? { mode: structuredContent.mode }
        : {}),
      ...(typeof structuredContent.model === "string"
        ? { model: structuredContent.model }
        : {}),
      ...(typeof structuredContent.resolution === "string"
        ? { resolution: structuredContent.resolution }
        : {}),
      ...(typeof structuredContent.durationSeconds === "number"
        ? { durationSeconds: structuredContent.durationSeconds }
        : {}),
      ...(typeof structuredContent.requiredCredits === "number"
        ? { requiredCredits: structuredContent.requiredCredits }
        : {}),
      ...(typeof structuredContent.availableCredits === "number"
        ? { availableCredits: structuredContent.availableCredits }
        : {}),
      ...(typeof structuredContent.reservedCredits === "number"
        ? { reservedCredits: structuredContent.reservedCredits }
        : {}),
      ...(typeof structuredContent.paidPackEligible === "boolean"
        ? { paidPackEligible: structuredContent.paidPackEligible }
        : {}),
      pricingInfoUrl:
        typeof structuredContent.pricingInfoUrl === "string"
          ? structuredContent.pricingInfoUrl
          : "https://seeli.ai/pricing",
    };
  }

  async getBalance(): Promise<QuoteAndBalanceResult> {
    this.requireApiKey();
    return this.quoteAndBalance({});
  }

  async uploadReferenceImage(
    filePath: string,
    model?: ImageModel,
  ): Promise<UploadedAsset> {
    this.requireApiKey();
    const resolvedPath = resolve(filePath);
    let bytes: Buffer;
    try {
      bytes = await readFile(resolvedPath);
    } catch (err) {
      throw createFriendlySeeliError({
        code: "invalid_settings",
        httpStatus: 400,
        rawMessage: `Unable to read reference image at ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    const mime = detectImageMime(bytes, resolvedPath);
    if (!mime) {
      throw createFriendlySeeliError({
        code: "invalid_settings",
        httpStatus: 400,
        rawMessage: `Unsupported reference image format at ${resolvedPath}. Supported formats: PNG, JPEG, WebP.`,
      });
    }

    const form = new FormData();
    const blob = new Blob([new Uint8Array(bytes)], { type: mime });
    form.append("file", blob, basename(resolvedPath));

    const query = new URLSearchParams({ mode: "edit" });
    if (model) {
      query.set("model", model);
    }

    const data = await this.requestRestJson<UploadedAsset>(
      `/api/assets?${query.toString()}`,
      {
        method: "POST",
        body: form,
      },
      { requireAuth: true },
    );

    if (!data || typeof data.id !== "string") {
      throw createFriendlySeeliError({
        code: "seeli_api_error",
        rawMessage: "Unexpected response from /api/assets: missing asset id.",
      });
    }
    return data;
  }

  async generateImage(input: GenerateImageInput): Promise<SeeliJobResult> {
    this.requireApiKey();
    const model: ImageModel = input.model ?? "seedream-5.5";
    const shouldWait = input.wait ?? true;

    if (
      input.transparent &&
      (model === "qwen-image-3" || model === "qwen-image-3-pro")
    ) {
      throw createFriendlySeeliError({
        code: "invalid_settings",
        httpStatus: 400,
        rawMessage: `Transparent RGBA output is supported on seedream-5.5 and nano-banana-3, not ${model}.`,
      });
    }

    // Path A: Local reference image provided -> upload via /api/assets, quote via /api/quotes, submit via /api/tasks
    if (input.reference_image_path) {
      const uploaded = await this.uploadReferenceImage(
        input.reference_image_path,
        model,
      );

      const resolution = input.resolution ?? "1K";
      const quoteBody: Record<string, unknown> = {
        mode: "edit",
        model,
        prompt: input.prompt,
        resolution,
        ratio: input.ratio ?? "source",
        assetId: uploaded.id,
      };
      if (
        input.transparent !== undefined &&
        model !== "qwen-image-3" &&
        model !== "qwen-image-3-pro"
      ) {
        quoteBody.transparent = input.transparent;
      }

      const quote = await this.requestRestJson<{
        id: string;
        credits: number;
        model: string;
        resolution?: string;
      }>(
        "/api/quotes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(quoteBody),
        },
        { requireAuth: true },
      );

      const task = await this.requestRestJson<{ id: string }>(
        "/api/tasks",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            quoteId: quote.id,
            idempotencyKey: toImageIdempotencyKey(input.requestKey),
          }),
        },
        { requireAuth: true },
      );

      const queuedResult: SeeliJobResult = {
        jobId: task.id,
        jobKind: "image_task",
        status: "queued",
        model: quote.model,
        mode: quote.resolution ?? resolution,
        creditsReserved: quote.credits,
        referenceAssetId: uploaded.id,
      };

      if (!shouldWait) {
        return queuedResult;
      }

      const finalResult = await this.pollRestImageTask(
        task.id,
        input.timeout_seconds ?? this.defaultTimeoutSeconds,
      );
      finalResult.referenceAssetId = uploaded.id;

      if (
        input.output_path &&
        finalResult.status === "completed" &&
        finalResult.media?.imageUrl
      ) {
        finalResult.savedOutput = await this.downloadToFile(
          finalResult.media.imageUrl,
          input.output_path,
        );
      }

      return finalResult;
    }

    // Path B: Pure text-to-image -> call remote MCP seeli_generate_image directly
    const mcpArgs: Record<string, unknown> = {
      prompt: input.prompt,
      model,
    };
    if (input.resolution !== undefined) mcpArgs.resolution = input.resolution;
    if (input.ratio !== undefined) mcpArgs.ratio = input.ratio;
    if (input.transparent !== undefined) mcpArgs.transparent = input.transparent;
    if (input.requestKey !== undefined) mcpArgs.requestKey = input.requestKey;

    const { structuredContent, meta } = await this.callRemoteMcpTool(
      "seeli_generate_image",
      mcpArgs,
      { requireAuth: true },
    );

    let result = parseMcpJobResult(structuredContent, meta, "image_task");

    if (shouldWait && !TERMINAL_JOB_STATUSES.has(result.status)) {
      result = await this.pollMcpJob(
        result.jobId,
        "image_task",
        input.timeout_seconds ?? this.defaultTimeoutSeconds,
      );
    }

    if (
      input.output_path &&
      result.status === "completed" &&
      result.media?.imageUrl
    ) {
      result.savedOutput = await this.downloadToFile(
        result.media.imageUrl,
        input.output_path,
      );
    }

    return result;
  }

  async generateSpeechTts(
    input: GenerateSpeechTtsInput,
  ): Promise<SeeliJobResult> {
    this.requireApiKey();
    const mcpArgs: Record<string, unknown> = {
      text: input.text,
    };
    if (input.speaker !== undefined) mcpArgs.speaker = input.speaker;
    if (input.format !== undefined) mcpArgs.format = input.format;
    if (input.speechRate !== undefined) mcpArgs.speechRate = input.speechRate;
    if (input.enableTimestamp !== undefined) {
      mcpArgs.enableTimestamp = input.enableTimestamp;
    } else if (input.subtitle_path) {
      mcpArgs.enableTimestamp = true;
    }
    if (input.requestKey !== undefined) mcpArgs.requestKey = input.requestKey;

    const { structuredContent, meta } = await this.callRemoteMcpTool(
      "seeli_generate_speech_tts",
      mcpArgs,
      { requireAuth: true },
    );

    const result = parseMcpJobResult(structuredContent, meta, "speech_tts");

    if (input.output_path && result.media?.audioUrl) {
      result.savedOutput = await this.downloadToFile(
        result.media.audioUrl,
        input.output_path,
      );
    }

    if (input.subtitle_path) {
      const subUrl = pickSubtitleUrl(result.media, input.subtitle_path);
      if (subUrl) {
        result.savedSubtitle = await this.downloadToFile(
          subUrl,
          input.subtitle_path,
        );
      }
    }

    return result;
  }

  async generateVideo(input: GenerateVideoInput): Promise<SeeliJobResult> {
    this.requireApiKey();
    const model = input.model ?? "seedance26-flash";
    const shouldWait = input.wait ?? Boolean(input.output_path);

    // Path A: Local first-frame reference image -> upload via /api/assets?mode=edit, quote via /api/creative-videos/quotes, submit via /api/creative-videos
    if (input.reference_image_path) {
      const uploaded = await this.uploadReferenceImage(
        input.reference_image_path,
      );

      const seconds = input.durationSeconds ?? 5;
      const resolution =
        input.resolution ?? (model === "minimax-h3" ? "768p" : "720p");
      const ratio = input.ratio ?? "16:9";
      const generateAudio =
        model === "minimax-h3" ? true : (input.generateAudio ?? true);

      const quote = await this.requestRestJson<{
        id: string;
        credits: number;
        model: string;
        tier?: string;
        seconds: number;
        resolution: string;
      }>(
        "/api/creative-videos/quotes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tier: model,
            prompt: input.prompt,
            resolution,
            seconds,
            ratio,
            generateAudio,
            assetId: uploaded.id,
          }),
        },
        { requireAuth: true },
      );

      const job = await this.requestRestJson<{ id: string }>(
        "/api/creative-videos",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            quoteId: quote.id,
            requestKey: toVideoRequestUuid(input.requestKey),
          }),
        },
        { requireAuth: true },
      );

      const queuedResult: SeeliJobResult = {
        jobId: job.id,
        jobKind: "video_generate",
        status: "queued",
        model: quote.model,
        mode: quote.resolution,
        durationSeconds: quote.seconds,
        creditsReserved: quote.credits,
        referenceAssetId: uploaded.id,
      };

      if (!shouldWait) {
        return queuedResult;
      }

      const finalResult = await this.pollRestVideoJob(
        job.id,
        input.timeout_seconds ?? Math.max(this.defaultTimeoutSeconds, 300),
      );
      finalResult.referenceAssetId = uploaded.id;

      if (
        input.output_path &&
        finalResult.status === "completed" &&
        finalResult.media?.videoUrl
      ) {
        finalResult.savedOutput = await this.downloadToFile(
          finalResult.media.videoUrl,
          input.output_path,
        );
      }

      return finalResult;
    }

    // Path B: Text-to-video -> call remote MCP seeli_generate_video
    const mcpArgs: Record<string, unknown> = {
      prompt: input.prompt,
      model,
    };
    if (input.durationSeconds !== undefined) {
      mcpArgs.durationSeconds = input.durationSeconds;
    }
    if (input.resolution !== undefined) mcpArgs.resolution = input.resolution;
    if (input.ratio !== undefined) mcpArgs.ratio = input.ratio;
    if (input.generateAudio !== undefined) {
      mcpArgs.generateAudio = input.generateAudio;
    }
    if (input.requestKey !== undefined) mcpArgs.requestKey = input.requestKey;

    const { structuredContent, meta } = await this.callRemoteMcpTool(
      "seeli_generate_video",
      mcpArgs,
      { requireAuth: true },
    );

    let result = parseMcpJobResult(structuredContent, meta, "video_generate");

    if (shouldWait && !TERMINAL_JOB_STATUSES.has(result.status)) {
      result = await this.pollMcpJob(
        result.jobId,
        "video_generate",
        input.timeout_seconds ?? Math.max(this.defaultTimeoutSeconds, 300),
      );
    }

    if (
      input.output_path &&
      result.status === "completed" &&
      result.media?.videoUrl
    ) {
      result.savedOutput = await this.downloadToFile(
        result.media.videoUrl,
        input.output_path,
      );
    }

    return result;
  }

  async planVideoAd(input: PlanVideoAdInput): Promise<SeeliJobResult> {
    this.requireApiKey();
    const mcpArgs: Record<string, unknown> = {
      brief: input.brief,
    };
    if (input.language !== undefined) mcpArgs.language = input.language;
    if (input.requestKey !== undefined) mcpArgs.requestKey = input.requestKey;

    const { structuredContent, meta } = await this.callRemoteMcpTool(
      "seeli_plan_video_ad",
      mcpArgs,
      { requireAuth: true },
    );

    let result = parseMcpJobResult(structuredContent, meta, "director_plan");
    const shouldWait = input.wait ?? true;

    if (shouldWait && !TERMINAL_JOB_STATUSES.has(result.status)) {
      result = await this.pollMcpJob(
        result.jobId,
        "director_plan",
        input.timeout_seconds ?? 120,
      );
    }

    return result;
  }

  async getJobStatus(input: GetJobStatusInput): Promise<SeeliJobResult> {
    this.requireApiKey();
    const { structuredContent, meta } = await this.callRemoteMcpTool(
      "seeli_get_job_status",
      {
        jobId: input.jobId,
        jobKind: input.jobKind,
      },
      { requireAuth: true },
    );

    const result = parseMcpJobResult(structuredContent, meta, input.jobKind);

    if (input.output_path && result.status === "completed") {
      const primaryUrl = pickPrimaryMediaUrl(result.media, input.jobKind);
      if (primaryUrl) {
        result.savedOutput = await this.downloadToFile(
          primaryUrl,
          input.output_path,
        );
      }
    }

    if (input.subtitle_path && result.status === "completed") {
      const subUrl = pickSubtitleUrl(result.media, input.subtitle_path);
      if (subUrl) {
        result.savedSubtitle = await this.downloadToFile(
          subUrl,
          input.subtitle_path,
        );
      }
    }

    return result;
  }

  async downloadToFile(
    rawUrl: string,
    outputPath: string,
  ): Promise<SavedArtifactInfo> {
    const resolvedUrl = new URL(rawUrl, `${this.baseUrl}/`);
    const baseOrigin = new URL(this.baseUrl).origin;
    const isSameOrigin = resolvedUrl.origin === baseOrigin;
    const isPreSignedPath =
      resolvedUrl.pathname.startsWith("/api/mcp/media/") ||
      resolvedUrl.pathname.startsWith("/api/creative-videos/stream/");

    const headers: Record<string, string> = {
      "User-Agent": `${PACKAGE_NAME}/${PACKAGE_VERSION}`,
    };
    if (isSameOrigin && !isPreSignedPath && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let response = await this.fetchImpl(resolvedUrl.toString(), {
      method: "GET",
      headers,
    });

    if (response.status === 401 && isSameOrigin && !headers.Authorization && this.apiKey) {
      response = await this.fetchImpl(resolvedUrl.toString(), {
        method: "GET",
        headers: {
          ...headers,
          Authorization: `Bearer ${this.apiKey}`,
        },
      });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw createFriendlySeeliError({
        code: response.status === 401 ? "invalid_api_key" : "download_failed",
        httpStatus: response.status,
        rawMessage:
          text.slice(0, 300) ||
          `Failed to download artifact (${response.status} ${response.statusText})`,
      });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const resolvedPath = resolve(outputPath);
    await mkdir(dirname(resolvedPath), { recursive: true });
    await writeFile(resolvedPath, buffer);

    const contentType = response.headers.get("content-type") ?? undefined;
    return {
      path: resolvedPath,
      bytes: buffer.byteLength,
      ...(contentType ? { contentType } : {}),
    };
  }

  private async pollMcpJob(
    jobId: string,
    jobKind: JobKind,
    timeoutSeconds: number,
  ): Promise<SeeliJobResult> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (true) {
      const status = await this.getJobStatus({ jobId, jobKind });
      if (TERMINAL_JOB_STATUSES.has(status.status)) {
        return status;
      }
      if (Date.now() >= deadline) {
        throw new SeeliApiError(
          `Timed out waiting for ${jobKind} job ${jobId} (last status: ${status.status}). ` +
            `Do not re-submit; poll seeli_get_job_status with jobId="${jobId}" and jobKind="${jobKind}".`,
          { code: "poll_timeout", httpStatus: 504 },
        );
      }
      await sleep(this.pollIntervalMs);
    }
  }

  private async pollRestImageTask(
    taskId: string,
    timeoutSeconds: number,
  ): Promise<SeeliJobResult> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (true) {
      const task = await this.requestRestJson<{
        id: string;
        status: string;
        mode?: string;
        model?: string;
        credits?: number;
        quotedCredits?: number;
        refundedCredits?: number;
        errorCode?: string | null;
        errorDetail?: string | null;
        outputs?: Array<{ id: string; mime?: string }>;
      }>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "GET" }, { requireAuth: true });

      if (TERMINAL_JOB_STATUSES.has(task.status)) {
        const firstOutput = task.outputs?.[0];
        const imageUrl = firstOutput?.id
          ? `${this.baseUrl}/api/assets/${encodeURIComponent(firstOutput.id)}?download=1`
          : undefined;
        return {
          jobId: task.id,
          jobKind: "image_task",
          status: task.status,
          mode: task.mode,
          model: task.model,
          creditsCharged:
            task.status === "completed" ? (task.credits ?? task.quotedCredits) : 0,
          refundedCredits: task.refundedCredits,
          errorCode: task.errorCode ?? null,
          errorDetail: task.errorDetail ?? null,
          ...(imageUrl ? { media: { imageUrl } } : {}),
        };
      }

      if (Date.now() >= deadline) {
        throw new SeeliApiError(
          `Timed out waiting for image_task ${taskId} (last status: ${task.status}). ` +
            `Do not re-submit; poll seeli_get_job_status with jobId="${taskId}" and jobKind="image_task".`,
          { code: "poll_timeout", httpStatus: 504 },
        );
      }
      await sleep(this.pollIntervalMs);
    }
  }

  private async pollRestVideoJob(
    jobId: string,
    timeoutSeconds: number,
  ): Promise<SeeliJobResult> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (true) {
      const job = await this.requestRestJson<{
        id: string;
        status: string;
        tier?: string;
        model?: string;
        resolution?: string;
        seconds?: number;
        credits?: number;
        errorCode?: string | null;
        errorDetail?: string | null;
        download?: string | null;
        streamUrl?: string | null;
      }>(
        `/api/creative-videos/${encodeURIComponent(jobId)}`,
        { method: "GET" },
        { requireAuth: true },
      );

      if (TERMINAL_JOB_STATUSES.has(job.status)) {
        let videoUrl: string | undefined;
        if (job.download) {
          videoUrl = new URL(job.download, `${this.baseUrl}/`).toString();
        } else if (job.streamUrl) {
          videoUrl = new URL(job.streamUrl, `${this.baseUrl}/`).toString();
        } else if (job.status === "completed") {
          videoUrl = `${this.baseUrl}/api/creative-videos/${encodeURIComponent(job.id)}/file?download=1`;
        }

        return {
          jobId: job.id,
          jobKind: "video_generate",
          status: job.status,
          mode: job.resolution,
          model: job.model ?? job.tier,
          durationSeconds: job.seconds,
          creditsCharged: job.status === "completed" ? job.credits : 0,
          errorCode: job.errorCode ?? null,
          errorDetail: job.errorDetail ?? null,
          ...(videoUrl ? { media: { videoUrl } } : {}),
        };
      }

      if (Date.now() >= deadline) {
        throw new SeeliApiError(
          `Timed out waiting for video_generate job ${jobId} (last status: ${job.status}). ` +
            `Do not re-submit; poll seeli_get_job_status with jobId="${jobId}" and jobKind="video_generate".`,
          { code: "poll_timeout", httpStatus: 504 },
        );
      }
      await sleep(this.pollIntervalMs);
    }
  }

  private async callRemoteMcpTool(
    name: string,
    args: Record<string, unknown>,
    options: { requireAuth: boolean },
  ): Promise<RemoteMcpCallResult> {
    if (options.requireAuth) {
      this.requireApiKey();
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": `${PACKAGE_NAME}/${PACKAGE_VERSION}`,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const payload = {
      jsonrpc: "2.0",
      id: this.rpcId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
      },
    };

    const response = await this.fetchImpl(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    const bodyText = await response.text();
    const parsed = parseJsonOrSse(bodyText);

    if (!response.ok) {
      throw extractHttpError(response.status, parsed, bodyText, retryAfterSeconds);
    }

    if (!parsed || typeof parsed !== "object") {
      throw createFriendlySeeliError({
        code: "seeli_api_error",
        httpStatus: response.status,
        rawMessage: "Invalid JSON-RPC response from Seeli MCP endpoint.",
      });
    }

    const rpc = parsed as Record<string, unknown>;
    if (rpc.error && typeof rpc.error === "object") {
      const errObj = rpc.error as Record<string, unknown>;
      const errData =
        errObj.data && typeof errObj.data === "object"
          ? (errObj.data as Record<string, unknown>)
          : undefined;
      throw createFriendlySeeliError({
        code:
          asString(errData?.code) ??
          asString(errData?.error) ??
          asString(errObj.code),
        httpStatus: response.status,
        rawMessage: asString(errObj.message),
        requiredCredits: asNumber(errData?.requiredCredits),
        availableCredits: asNumber(errData?.availableCredits),
        pricingInfoUrl: asString(errData?.pricingInfoUrl),
        retryAfterSeconds,
      });
    }

    const result =
      rpc.result && typeof rpc.result === "object"
        ? (rpc.result as Record<string, unknown>)
        : {};
    const structuredContent =
      result.structuredContent && typeof result.structuredContent === "object"
        ? (result.structuredContent as Record<string, unknown>)
        : {};
    const meta =
      result._meta && typeof result._meta === "object"
        ? (result._meta as Record<string, unknown>)
        : {};
    const contentText = extractFirstTextContent(result.content);

    // Handle MCP isError: true or structured insufficientCredits
    if (result.isError === true) {
      const parsedText = tryParseJsonObject(contentText);
      throw createFriendlySeeliError({
        code:
          asString(parsedText?.code) ??
          asString(parsedText?.error) ??
          asString(structuredContent.code) ??
          asString(structuredContent.error),
        httpStatus: asNumber(parsedText?.status) ?? response.status,
        rawMessage:
          asString(parsedText?.message) ??
          asString(structuredContent.message) ??
          contentText,
        requiredCredits:
          asNumber(parsedText?.requiredCredits) ??
          asNumber(structuredContent.requiredCredits),
        availableCredits:
          asNumber(parsedText?.availableCredits) ??
          asNumber(structuredContent.availableCredits),
        pricingInfoUrl:
          asString(parsedText?.pricingInfoUrl) ??
          asString(structuredContent.pricingInfoUrl),
        retryAfterSeconds,
      });
    }

    if (structuredContent.insufficientCredits === true) {
      throw createFriendlySeeliError({
        code: "insufficient_credits",
        httpStatus: 402,
        requiredCredits: asNumber(structuredContent.requiredCredits),
        availableCredits: asNumber(structuredContent.availableCredits),
        pricingInfoUrl: asString(structuredContent.pricingInfoUrl),
        rawMessage: contentText,
      });
    }

    // Fallback if server only returned JSON inside content[0].text
    const effectiveStructured =
      Object.keys(structuredContent).length > 0
        ? structuredContent
        : (tryParseJsonObject(contentText) ?? {});

    return {
      structuredContent: effectiveStructured,
      meta,
      text: contentText,
    };
  }

  private async requestRestJson<T>(
    path: string,
    init: RequestInit,
    options: { requireAuth: boolean },
  ): Promise<T> {
    if (options.requireAuth) {
      this.requireApiKey();
    }

    const headers = new Headers(init.headers);
    headers.set("User-Agent", `${PACKAGE_NAME}/${PACKAGE_VERSION}`);
    if (this.apiKey) {
      headers.set("Authorization", `Bearer ${this.apiKey}`);
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    const bodyText = await response.text();
    const parsed = tryParseJsonObject(bodyText);

    if (!response.ok) {
      throw extractHttpError(response.status, parsed, bodyText, retryAfterSeconds);
    }

    return (parsed ?? {}) as T;
  }

  private requireApiKey(): string {
    if (!this.apiKey) {
      throw createFriendlySeeliError({ code: "missing_api_key", httpStatus: 401 });
    }
    return this.apiKey;
  }
}

function parseMcpJobResult(
  structured: Record<string, unknown>,
  meta: Record<string, unknown>,
  fallbackKind: JobKind,
): SeeliJobResult {
  const media: JobMediaUrls = {};
  if (typeof meta.imageUrl === "string") media.imageUrl = meta.imageUrl;
  if (typeof meta.videoUrl === "string") media.videoUrl = meta.videoUrl;
  if (typeof meta.audioUrl === "string") media.audioUrl = meta.audioUrl;
  if (typeof meta.srtUrl === "string") media.srtUrl = meta.srtUrl;
  if (typeof meta.vttUrl === "string") media.vttUrl = meta.vttUrl;

  const jobKind = (asString(structured.jobKind) as JobKind | undefined) ?? fallbackKind;
  const shots = Array.isArray(structured.shots)
    ? (structured.shots as StoryboardShot[])
    : undefined;

  return {
    jobId: asString(structured.jobId) ?? "",
    jobKind,
    status: asString(structured.status) ?? "unknown",
    ...(asString(structured.stage) ? { stage: asString(structured.stage) } : {}),
    ...(asString(structured.mode) ? { mode: asString(structured.mode) } : {}),
    ...(asString(structured.model) ? { model: asString(structured.model) } : {}),
    ...(asNumber(structured.durationSeconds) !== undefined
      ? { durationSeconds: asNumber(structured.durationSeconds) }
      : {}),
    ...(asNumber(structured.creditsReserved) !== undefined
      ? { creditsReserved: asNumber(structured.creditsReserved) }
      : {}),
    ...(asNumber(structured.creditsCharged) !== undefined
      ? { creditsCharged: asNumber(structured.creditsCharged) }
      : {}),
    ...(asNumber(structured.estimatedCredits) !== undefined
      ? { estimatedCredits: asNumber(structured.estimatedCredits) }
      : {}),
    ...(asString(structured.workspaceId)
      ? { workspaceId: asString(structured.workspaceId) }
      : {}),
    ...(asString(structured.workspaceUrl)
      ? { workspaceUrl: asString(structured.workspaceUrl) }
      : {}),
    ...(asString(structured.studioUrl)
      ? { studioUrl: asString(structured.studioUrl) }
      : {}),
    ...(shots ? { shots } : {}),
    ...(asString(structured.clarification)
      ? { clarification: asString(structured.clarification) }
      : {}),
    ...(Object.keys(media).length > 0 ? { media } : {}),
  };
}

function pickPrimaryMediaUrl(
  media: JobMediaUrls | undefined,
  jobKind: JobKind,
): string | undefined {
  if (!media) return undefined;
  if (jobKind === "image_task") return media.imageUrl;
  if (jobKind === "speech_tts") return media.audioUrl;
  if (jobKind === "video_generate" || jobKind === "video_upscale") {
    return media.videoUrl;
  }
  return media.videoUrl ?? media.audioUrl ?? media.imageUrl;
}

function pickSubtitleUrl(
  media: JobMediaUrls | undefined,
  subtitlePath: string,
): string | undefined {
  if (!media) return undefined;
  if (subtitlePath.toLowerCase().endsWith(".vtt")) {
    return media.vttUrl ?? media.srtUrl;
  }
  return media.srtUrl ?? media.vttUrl;
}

function detectImageMime(bytes: Buffer, filePath: string): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return null;
}

function toImageIdempotencyKey(requestKey?: string): string {
  if (!requestKey || !requestKey.trim()) {
    return randomUUID();
  }
  const trimmed = requestKey.trim();
  if (IMAGE_IDEMPOTENCY_REGEX.test(trimmed)) {
    return trimmed;
  }
  return deterministicUuid(trimmed);
}

function toVideoRequestUuid(requestKey?: string): string {
  if (!requestKey || !requestKey.trim()) {
    return randomUUID();
  }
  const trimmed = requestKey.trim();
  if (UUID_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return deterministicUuid(trimmed);
}

function deterministicUuid(seed: string): string {
  const hash = createHash("sha256").update(`seeli-mcp:${seed}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function parseJsonOrSse(raw: string): Record<string, unknown> | null {
  const direct = tryParseJsonObject(raw);
  if (direct) return direct;

  // Handle text/event-stream responses with `data: {...}` lines
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith("data:")) {
      const candidate = tryParseJsonObject(line.slice(5).trim());
      if (candidate) return candidate;
    }
  }
  return null;
}

function tryParseJsonObject(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractFirstTextContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const item of content) {
    if (
      item &&
      typeof item === "object" &&
      (item as Record<string, unknown>).type === "text" &&
      typeof (item as Record<string, unknown>).text === "string"
    ) {
      return (item as Record<string, unknown>).text as string;
    }
  }
  return undefined;
}

function extractHttpError(
  status: number,
  parsed: Record<string, unknown> | null,
  bodyText: string,
  retryAfterSeconds?: number,
): SeeliApiError {
  const errorObj =
    parsed?.error && typeof parsed.error === "object"
      ? (parsed.error as Record<string, unknown>)
      : undefined;
  const code =
    asString(parsed?.code) ??
    asString(parsed?.error) ??
    asString(errorObj?.code);
  const rawMessage =
    asString(parsed?.message) ??
    asString(errorObj?.message) ??
    asString(parsed?.detail) ??
    (bodyText.trim() ? bodyText.trim().slice(0, 400) : undefined);

  return createFriendlySeeliError({
    code,
    httpStatus: status,
    rawMessage,
    requiredCredits: asNumber(parsed?.requiredCredits),
    availableCredits: asNumber(parsed?.availableCredits),
    pricingInfoUrl: asString(parsed?.pricingInfoUrl),
    retryAfterSeconds,
  });
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
