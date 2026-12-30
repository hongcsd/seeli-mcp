import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SeeliClient } from "./client.js";
import { SeeliApiError } from "./errors.js";
import {
  IMAGE_MODELS,
  IMAGE_RATIOS,
  IMAGE_RESOLUTIONS,
  JOB_KINDS,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  QUOTE_MODES,
  QUOTE_RESOLUTIONS,
  TTS_FORMATS,
  VIDEO_MODELS,
  VIDEO_RATIOS,
  VIDEO_RESOLUTIONS,
  type SeeliClientOptions,
} from "./types.js";

const SERVER_INSTRUCTIONS =
  "Use seeli_quote_and_balance (0 credits, works without an API key) to check exact model pricing and wallet eligibility before paid runs. " +
  "Use seeli_plan_video_ad (0 credits) for storyboards. " +
  "Use seeli_generate_image, seeli_generate_speech_tts, and seeli_generate_video for generation (with optional local reference_image_path upload and output_path file saving). " +
  "Poll seeli_get_job_status with jobId and jobKind instead of resubmitting uncertain jobs. Failed or blocked runs refund 100% automatically.";

export function createSeeliMcpServer(
  clientOrOptions?: SeeliClient | SeeliClientOptions,
): McpServer {
  const client =
    clientOrOptions instanceof SeeliClient
      ? clientOrOptions
      : new SeeliClient(clientOrOptions);

  const server = new McpServer(
    {
      name: PACKAGE_NAME,
      version: PACKAGE_VERSION,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  // 1. seeli_quote_and_balance (0 credits, anonymous or authenticated)
  server.registerTool(
    "seeli_quote_and_balance",
    {
      title: "Quote & wallet balance",
      description:
        "Check exact credit pricing for any Seeli video, image, audio, or TTS model (0 credits, works even without SEELI_API_KEY). When SEELI_API_KEY is set, also returns live availableCredits, reservedCredits, and paidPackEligible.",
      inputSchema: {
        mode: z
          .enum(QUOTE_MODES)
          .optional()
          .describe(
            "Model or workflow slug (e.g. happywan, seedance26-flash, minimax-h3, nano-banana-3, seedream-5.5, qwen-image-3, qwen-image-3-pro, speech_tts).",
          ),
        durationSeconds: z
          .number()
          .min(1)
          .max(60)
          .optional()
          .describe("Clip duration in seconds (for video/audio modes)."),
        resolution: z
          .enum(QUOTE_RESOLUTIONS)
          .optional()
          .describe(
            "Target resolution (480p/720p/768p/1080p/2k/4k for video; 1K/1.5K/2K/4K for image).",
          ),
        referenceCount: z
          .number()
          .int()
          .min(0)
          .max(10)
          .optional()
          .describe("Number of reference images (0-10)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => runTool(() => client.quoteAndBalance(args)),
  );

  // 2. seeli_generate_image (8-45 cr, supports local reference_image_path + output_path)
  server.registerTool(
    "seeli_generate_image",
    {
      title: "Generate or edit an image",
      description:
        "Generate or edit a 1K-4K image (8-45 cr) with seedream-5.5, nano-banana-3, qwen-image-3, or qwen-image-3-pro. Supports native RGBA transparent backgrounds (seedream-5.5 & nano-banana-3), automatic upload of a local reference_image_path via /api/assets, async polling, and saving output PNG/WebP directly to output_path. Failed runs refund 100% automatically.",
      inputSchema: {
        prompt: z
          .string()
          .min(3)
          .max(2000)
          .describe("Detailed image generation or edit prompt."),
        model: z
          .enum(IMAGE_MODELS)
          .optional()
          .describe(
            "Image model slug: seedream-5.5 (default, 8/10/20 cr), nano-banana-3 (12/25/45 cr up to 4K + RGBA), qwen-image-3 (10/12 cr dense text), qwen-image-3-pro (15/25 cr).",
          ),
        resolution: z
          .enum(IMAGE_RESOLUTIONS)
          .optional()
          .describe("Output resolution: 1K, 1.5K (seedream-5.5), 2K, or 4K (nano-banana-3)."),
        ratio: z
          .enum(IMAGE_RATIOS)
          .optional()
          .describe("Aspect ratio (e.g. 1:1, 16:9, 9:16, 4:3, 3:4)."),
        transparent: z
          .boolean()
          .optional()
          .describe(
            "Generate native RGBA transparent PNG at zero surcharge (supported on seedream-5.5 and nano-banana-3).",
          ),
        reference_image_path: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional local PNG/JPEG/WebP file path to upload to /api/assets as an edit reference image.",
          ),
        output_path: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional local file path to save the completed image directly to disk (e.g. ./assets/hero.png).",
          ),
        wait: z
          .boolean()
          .optional()
          .describe(
            "Wait and poll until completion (default: true). Set false to return jobId immediately.",
          ),
        timeout_seconds: z
          .number()
          .int()
          .min(5)
          .max(600)
          .optional()
          .describe("Max seconds to wait while polling (default: 180)."),
        requestKey: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe(
            "Stable idempotency key for this action. Reuse on retries to prevent double charging.",
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => runTool(() => client.generateImage(args)),
  );

  // 3. seeli_generate_speech_tts (5 cr, synchronous + optional output_path & subtitle_path)
  server.registerTool(
    "seeli_generate_speech_tts",
    {
      title: "Generate voiceover (Seed-TTS 3.0)",
      description:
        "Synthesize English or Chinese commercial voiceover (5 credits, Seed-TTS 3.0) with synchronized .srt and .vtt subtitles. Optionally saves audio to output_path and subtitles to subtitle_path. Failed runs charge 0 credits.",
      inputSchema: {
        text: z
          .string()
          .min(1)
          .max(600)
          .describe("Voiceover script text (1-600 characters)."),
        speaker: z
          .string()
          .min(3)
          .max(80)
          .optional()
          .describe(
            "Optional Seed-TTS 3.0 speaker ID (e.g. en_female_commercial_warm, en_male_cinematic_narrator). Auto-selected by script language if omitted.",
          ),
        format: z
          .enum(TTS_FORMATS)
          .optional()
          .describe("Audio format: mp3 (default) or wav."),
        speechRate: z
          .number()
          .min(-50)
          .max(100)
          .optional()
          .describe("Speech speed adjustment from -50 (slower) to 100 (faster)."),
        enableTimestamp: z
          .boolean()
          .optional()
          .describe("Generate word/sentence timestamps for SRT/VTT subtitles (default true when subtitle_path is set)."),
        output_path: z
          .string()
          .min(1)
          .optional()
          .describe("Optional local path to save the synthesized audio file (e.g. ./voice.mp3)."),
        subtitle_path: z
          .string()
          .min(1)
          .optional()
          .describe("Optional local path to save timed subtitles (.srt or .vtt)."),
        requestKey: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe("Stable idempotency key for safe retries."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => runTool(() => client.generateSpeechTts(args)),
  );

  // 4. seeli_generate_video (50-220+ cr, optional local first-frame upload, wait & output_path)
  server.registerTool(
    "seeli_generate_video",
    {
      title: "Generate native-audio video",
      description:
        "Generate a 4s-45s native-audio MP4 video (50-220+ cr) with happywan (5s-45s), seedance26-flash (4s-30s), or minimax-h3 (4s-15s 32 kHz stereo). Supports optional local first-frame image upload via reference_image_path, optional async polling (wait), and saving MP4 directly to output_path. Failed or blocked runs refund 100% automatically.",
      inputSchema: {
        prompt: z
          .string()
          .min(3)
          .max(2000)
          .describe("Video scene, motion, camera, and audio prompt."),
        model: z
          .enum(VIDEO_MODELS)
          .optional()
          .describe(
            "Video model slug: seedance26-flash (default, 60/100/220 cr per 5s), happywan (50/100/200 cr per 5s, up to 45s), or minimax-h3 (70/115 cr per 5s, 768p/2k stereo).",
          ),
        durationSeconds: z
          .number()
          .int()
          .min(4)
          .max(45)
          .optional()
          .describe("Clip length in seconds (4-45 depending on model)."),
        resolution: z
          .enum(VIDEO_RESOLUTIONS)
          .optional()
          .describe("Resolution: 480p/720p/1080p (seedance26-flash, happywan) or 768p/2k (minimax-h3)."),
        ratio: z
          .enum(VIDEO_RATIOS)
          .optional()
          .describe("Aspect ratio (16:9, 9:16, 1:1, 4:3, 3:4)."),
        generateAudio: z
          .boolean()
          .optional()
          .describe("Include native synchronized audio (always true for minimax-h3)."),
        reference_image_path: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional local PNG/JPEG/WebP first-frame image path to upload via /api/assets for Image-to-Video.",
          ),
        output_path: z
          .string()
          .min(1)
          .optional()
          .describe("Optional local path to save the completed MP4 (implies wait=true unless wait=false)."),
        wait: z
          .boolean()
          .optional()
          .describe(
            "Wait and poll until completion (defaults to true when output_path is set, false otherwise).",
          ),
        timeout_seconds: z
          .number()
          .int()
          .min(5)
          .max(900)
          .optional()
          .describe("Max seconds to wait while polling (default: 300)."),
        requestKey: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe("Stable idempotency key. Reuse on retries to prevent double charging."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => runTool(() => client.generateVideo(args)),
  );

  // 5. seeli_plan_video_ad (0 credits, allowed on unpaid accounts)
  server.registerTool(
    "seeli_plan_video_ad",
    {
      title: "Plan a video ad (0 credits)",
      description:
        "Draft a structured multi-shot video storyboard with per-shot duration, camera guidance, model recommendations, and credit estimates saved in a Seeli Studio workspace (0 credits, works on unpaid accounts, no rendering).",
      inputSchema: {
        brief: z
          .string()
          .min(1)
          .max(4000)
          .describe("Product URL, pitch, or creative brief for the video ad."),
        language: z
          .enum(["en", "zh"])
          .optional()
          .describe("Output storyboard language (en or zh)."),
        wait: z
          .boolean()
          .optional()
          .describe("Wait for the storyboard shots to finish generating (default: true)."),
        timeout_seconds: z
          .number()
          .int()
          .min(5)
          .max(300)
          .optional()
          .describe("Max seconds to wait while polling (default: 120)."),
        requestKey: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe("Stable idempotency key for this planning request."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => runTool(() => client.planVideoAd(args)),
  );

  // 6. seeli_get_job_status (0 credits + optional one-click download to output_path)
  server.registerTool(
    "seeli_get_job_status",
    {
      title: "Check job status & download",
      description:
        "Poll any previously submitted Seeli async job by jobId and jobKind (0 credits). Returns status and fresh 20-minute signed download URLs once completed, and optionally downloads the output directly to output_path (and subtitle_path).",
      inputSchema: {
        jobId: z.string().min(1).describe("Job ID returned when the job was submitted."),
        jobKind: z
          .enum(JOB_KINDS)
          .describe(
            "Job kind: director_plan, image_task, video_generate, speech_tts, audio_studio, or video_upscale.",
          ),
        output_path: z
          .string()
          .min(1)
          .optional()
          .describe("Optional local path to download the completed image, video, or audio file."),
        subtitle_path: z
          .string()
          .min(1)
          .optional()
          .describe("Optional local path to download timed subtitles (.srt or .vtt) if available."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => runTool(() => client.getJobStatus(args)),
  );

  return server;
}

export async function startStdioServer(
  options?: SeeliClientOptions,
): Promise<void> {
  const server = createSeeliMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function runTool(fn: () => Promise<unknown>) {
  try {
    const result = await fn();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (err) {
    if (err instanceof SeeliApiError) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(err.toStructuredObject(), null, 2),
          },
        ],
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ error: "unexpected_error", message }, null, 2),
        },
      ],
    };
  }
}
