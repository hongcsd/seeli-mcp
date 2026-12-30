#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SeeliClient } from "./client.js";
import {
  renderClientConfig,
  SUPPORTED_CONFIG_CLIENTS,
  type ConfigClient,
} from "./config-snippets.js";
import { SeeliApiError } from "./errors.js";
import { startStdioServer } from "./server.js";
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
  type ImageModel,
  type ImageRatio,
  type ImageResolution,
  type JobKind,
  type QuoteMode,
  type QuoteResolution,
  type SeeliJobResult,
  type TtsFormat,
  type VideoModel,
  type VideoRatio,
  type VideoResolution,
} from "./types.js";

const HELP_TEXT = `seeli-mcp v${PACKAGE_VERSION} — Official MCP Server & CLI for Seeli.ai

Usage:
  seeli-mcp                              Start local stdio MCP server (for Claude, Cursor, Codex, Windsurf)
  seeli-mcp quote [options]              0-credit model price estimator (no API key required)
  seeli-mcp balance [--json]             Check live wallet balance & paid-pack status (0 credits)
  seeli-mcp image [options]              Generate or edit a 1K-4K image (optional local --ref & --out)
  seeli-mcp tts [options]                Synthesize Seed-TTS 3.0 voiceover (5 cr) + SRT/VTT subtitles
  seeli-mcp video [options]              Generate native-audio MP4 video (optional local --ref & --out)
  seeli-mcp plan [options]               Draft a 0-credit multi-shot video storyboard
  seeli-mcp status [options]             Poll an async job & optionally download output to disk
  seeli-mcp config --client <name>       Print copy-paste MCP config (claude|cursor|codex|chatgpt|claude-desktop|windsurf)

Examples:
  seeli-mcp quote --mode happywan --seconds 5 --resolution 720p
  seeli-mcp balance
  seeli-mcp image --prompt "Matte black espresso machine" --model nano-banana-3 --resolution 1K --transparent --out ./espresso.png
  seeli-mcp tts --text "Meet Seeli: one wallet for AI video, images, and audio." --out ./voice.mp3 --srt ./voice.srt
  seeli-mcp video --prompt "Macro pour-over coffee at sunrise, gentle steam" --tier seedance26-flash --seconds 5 --resolution 720p --out ./clip.mp4
  seeli-mcp config --client cursor

Environment:
  SEELI_API_KEY   Static API key (sk_seeli_...) from https://seeli.ai/account
  SEELI_BASE_URL  Optional API base URL override (default: https://seeli.ai)

Docs: https://seeli.ai/developers · Pricing (packs from $19.90, never expire): https://seeli.ai/pricing
`;

interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

export async function runCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;

  // No subcommand or explicit "serve" -> start MCP stdio server
  if (!command || command === "serve") {
    await startStdioServer();
    return 0;
  }

  if (command === "-h" || command === "--help" || command === "help") {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (command === "-v" || command === "--version" || command === "version") {
    process.stdout.write(`${PACKAGE_NAME} ${PACKAGE_VERSION}\n`);
    return 0;
  }

  try {
    const parsed = parseArgs(rest);
    const jsonMode = Boolean(parsed.flags.json);
    const baseUrl = asOptString(parsed.flags["base-url"]);
    const apiKey = asOptString(parsed.flags["api-key"]);
    const client = new SeeliClient({
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
    });

    switch (command) {
      case "quote": {
        const mode = asOptEnum(parsed.flags.mode, QUOTE_MODES, "--mode");
        const secondsRaw = parsed.flags.seconds ?? parsed.flags.duration;
        const durationSeconds = asOptNumber(secondsRaw, "--seconds");
        const resolution = asOptEnum(
          parsed.flags.resolution,
          QUOTE_RESOLUTIONS,
          "--resolution",
        );
        const refsRaw = parsed.flags.refs ?? parsed.flags["reference-count"];
        const referenceCount = asOptInt(refsRaw, "--refs");

        const result = await client.quoteAndBalance({
          ...(mode ? { mode: mode as QuoteMode } : {}),
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
          ...(resolution ? { resolution: resolution as QuoteResolution } : {}),
          ...(referenceCount !== undefined ? { referenceCount } : {}),
        });

        if (jsonMode) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          printQuote(result);
        }
        return 0;
      }

      case "balance": {
        const result = await client.getBalance();
        if (jsonMode) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          printQuote(result);
        }
        return 0;
      }

      case "image": {
        const prompt = asOptString(parsed.flags.prompt) ?? parsed.positional.join(" ").trim();
        if (!prompt) {
          throw new Error(
            'Missing --prompt. Example: seeli-mcp image --prompt "Amber serum bottle" --model nano-banana-3 --resolution 1K --out ./out.png',
          );
        }
        const model = asOptEnum(parsed.flags.model, IMAGE_MODELS, "--model");
        const resolution = asOptEnum(
          parsed.flags.resolution,
          IMAGE_RESOLUTIONS,
          "--resolution",
        );
        const ratio = asOptEnum(parsed.flags.ratio, IMAGE_RATIOS, "--ratio");
        const transparent =
          parsed.flags.transparent !== undefined
            ? Boolean(parsed.flags.transparent)
            : undefined;
        const referencePath = asOptString(parsed.flags.ref ?? parsed.flags["reference-image"]);
        const outputPath = asOptString(parsed.flags.out ?? parsed.flags.output);
        const wait = parsed.flags["no-wait"] ? false : true;
        const requestKey = asOptString(parsed.flags["request-key"]);
        const timeoutSeconds = asOptInt(parsed.flags.timeout, "--timeout");

        const result = await client.generateImage({
          prompt,
          ...(model ? { model: model as ImageModel } : {}),
          ...(resolution ? { resolution: resolution as ImageResolution } : {}),
          ...(ratio ? { ratio: ratio as ImageRatio } : {}),
          ...(transparent !== undefined ? { transparent } : {}),
          ...(referencePath ? { reference_image_path: referencePath } : {}),
          ...(outputPath ? { output_path: outputPath } : {}),
          wait,
          ...(timeoutSeconds !== undefined ? { timeout_seconds: timeoutSeconds } : {}),
          ...(requestKey ? { requestKey } : {}),
        });

        printJobOutput(result, jsonMode);
        return result.status === "failed" ? 1 : 0;
      }

      case "tts": {
        const text = asOptString(parsed.flags.text) ?? parsed.positional.join(" ").trim();
        if (!text) {
          throw new Error(
            'Missing --text. Example: seeli-mcp tts --text "Hello from Seeli" --out ./voice.mp3 --srt ./voice.srt',
          );
        }
        const speaker = asOptString(parsed.flags.speaker);
        const format = asOptEnum(parsed.flags.format, TTS_FORMATS, "--format");
        const speechRate = asOptNumber(parsed.flags["speech-rate"], "--speech-rate");
        const outputPath = asOptString(parsed.flags.out ?? parsed.flags.output);
        const subtitlePath = asOptString(
          parsed.flags.srt ?? parsed.flags.vtt ?? parsed.flags.subtitle,
        );
        const requestKey = asOptString(parsed.flags["request-key"]);

        const result = await client.generateSpeechTts({
          text,
          ...(speaker ? { speaker } : {}),
          ...(format ? { format: format as TtsFormat } : {}),
          ...(speechRate !== undefined ? { speechRate } : {}),
          ...(outputPath ? { output_path: outputPath } : {}),
          ...(subtitlePath ? { subtitle_path: subtitlePath } : {}),
          ...(requestKey ? { requestKey } : {}),
        });

        printJobOutput(result, jsonMode);
        return result.status === "failed" ? 1 : 0;
      }

      case "video": {
        const prompt = asOptString(parsed.flags.prompt) ?? parsed.positional.join(" ").trim();
        if (!prompt) {
          throw new Error(
            'Missing --prompt. Example: seeli-mcp video --prompt "Sunrise over espresso bar" --tier seedance26-flash --seconds 5 --resolution 720p --out ./clip.mp4',
          );
        }
        const modelRaw = parsed.flags.tier ?? parsed.flags.model;
        const model = asOptEnum(modelRaw, VIDEO_MODELS, "--tier/--model");
        const durationSeconds = asOptInt(
          parsed.flags.seconds ?? parsed.flags.duration,
          "--seconds",
        );
        const resolution = asOptEnum(
          parsed.flags.resolution,
          VIDEO_RESOLUTIONS,
          "--resolution",
        );
        const ratio = asOptEnum(parsed.flags.ratio, VIDEO_RATIOS, "--ratio");
        const generateAudio = parsed.flags["no-audio"] ? false : undefined;
        const referencePath = asOptString(parsed.flags.ref ?? parsed.flags["reference-image"]);
        const outputPath = asOptString(parsed.flags.out ?? parsed.flags.output);
        const wait = parsed.flags["no-wait"] ? false : true;
        const requestKey = asOptString(parsed.flags["request-key"]);
        const timeoutSeconds = asOptInt(parsed.flags.timeout, "--timeout");

        const result = await client.generateVideo({
          prompt,
          ...(model ? { model: model as VideoModel } : {}),
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
          ...(resolution ? { resolution: resolution as VideoResolution } : {}),
          ...(ratio ? { ratio: ratio as VideoRatio } : {}),
          ...(generateAudio !== undefined ? { generateAudio } : {}),
          ...(referencePath ? { reference_image_path: referencePath } : {}),
          ...(outputPath ? { output_path: outputPath } : {}),
          wait,
          ...(timeoutSeconds !== undefined ? { timeout_seconds: timeoutSeconds } : {}),
          ...(requestKey ? { requestKey } : {}),
        });

        printJobOutput(result, jsonMode);
        return result.status === "failed" ? 1 : 0;
      }

      case "plan": {
        const brief = asOptString(parsed.flags.brief) ?? parsed.positional.join(" ").trim();
        if (!brief) {
          throw new Error(
            'Missing --brief. Example: seeli-mcp plan --brief "15s launch video for a travel pour-over coffee kit"',
          );
        }
        const language = asOptEnum(parsed.flags.language, ["en", "zh"] as const, "--language");
        const wait = parsed.flags["no-wait"] ? false : true;
        const requestKey = asOptString(parsed.flags["request-key"]);

        const result = await client.planVideoAd({
          brief,
          ...(language ? { language: language as "en" | "zh" } : {}),
          wait,
          ...(requestKey ? { requestKey } : {}),
        });

        printJobOutput(result, jsonMode);
        return result.status === "failed" ? 1 : 0;
      }

      case "status": {
        const jobId = asOptString(parsed.flags["job-id"] ?? parsed.flags.id) ?? parsed.positional[0];
        const jobKind = asOptEnum(
          parsed.flags.kind ?? parsed.flags["job-kind"],
          JOB_KINDS,
          "--kind",
        );
        if (!jobId || !jobKind) {
          throw new Error(
            `Both --job-id and --kind (${JOB_KINDS.join("|")}) are required.`,
          );
        }
        const outputPath = asOptString(parsed.flags.out ?? parsed.flags.output);
        const subtitlePath = asOptString(
          parsed.flags.srt ?? parsed.flags.vtt ?? parsed.flags.subtitle,
        );

        const result = await client.getJobStatus({
          jobId,
          jobKind: jobKind as JobKind,
          ...(outputPath ? { output_path: outputPath } : {}),
          ...(subtitlePath ? { subtitle_path: subtitlePath } : {}),
        });

        printJobOutput(result, jsonMode);
        return result.status === "failed" ? 1 : 0;
      }

      case "config": {
        const clientName = asOptEnum(
          parsed.flags.client ?? parsed.positional[0],
          SUPPORTED_CONFIG_CLIENTS,
          "--client",
        );
        if (!clientName) {
          throw new Error(
            `Missing --client. Supported values: ${SUPPORTED_CONFIG_CLIENTS.join(", ")}.`,
          );
        }
        const transport = asOptEnum(
          parsed.flags.transport,
          ["stdio", "http"] as const,
          "--transport",
        );
        const rendered = renderClientConfig(clientName as ConfigClient, {
          ...(transport ? { transport: transport as "stdio" | "http" } : {}),
        });
        process.stdout.write(`${rendered}\n`);
        return 0;
      }

      default:
        process.stderr.write(
          `Unknown command: ${command}\nRun "seeli-mcp --help" for available commands.\n`,
        );
        return 1;
    }
  } catch (err) {
    if (err instanceof SeeliApiError) {
      process.stderr.write(`Error [${err.code}]: ${err.message}\n`);
    } else {
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
    return 1;
  }
}

function parseArgs(args: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  const BOOLEAN_FLAGS = new Set([
    "json",
    "transparent",
    "no-wait",
    "no-audio",
    "help",
  ]);

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else {
          const next = args[i + 1];
          if (next === undefined || next.startsWith("--")) {
            flags[key] = true;
          } else {
            flags[key] = next;
            i++;
          }
        }
      }
    } else {
      positional.push(token);
    }
  }

  return { flags, positional };
}

function asOptString(value: string | boolean | undefined): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  return undefined;
}

function asOptNumber(
  value: string | boolean | undefined,
  flagName: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") {
    throw new Error(`${flagName} requires a numeric value.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid number for ${flagName}: ${value}`);
  }
  return n;
}

function asOptInt(
  value: string | boolean | undefined,
  flagName: string,
): number | undefined {
  const n = asOptNumber(value, flagName);
  if (n !== undefined && !Number.isInteger(n)) {
    throw new Error(`${flagName} must be an integer, got: ${value}`);
  }
  return n;
}

function asOptEnum<T extends readonly string[]>(
  value: string | boolean | undefined,
  allowed: T,
  flagName: string,
): T[number] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new Error(
      `Invalid value for ${flagName}: ${String(value)}. Expected one of: ${allowed.join(", ")}.`,
    );
  }
  return value;
}

function printQuote(result: Awaited<ReturnType<SeeliClient["quoteAndBalance"]>>): void {
  const lines: string[] = [];
  if (result.model || result.mode) {
    const specParts = [
      result.model ?? result.mode,
      result.resolution,
      result.durationSeconds !== undefined ? `${result.durationSeconds}s` : undefined,
    ].filter(Boolean);
    lines.push(`Model:            ${specParts.join(" · ")}`);
  }
  if (result.requiredCredits !== undefined) {
    lines.push(`Required credits: ${result.requiredCredits} cr`);
  }
  lines.push(`Authenticated:    ${result.authenticated ? "yes" : "no (anonymous 0-credit quote)"}`);
  if (result.authenticated) {
    lines.push(`Available:        ${result.availableCredits ?? 0} cr`);
    lines.push(`Reserved:         ${result.reservedCredits ?? 0} cr`);
    lines.push(
      `Paid API active:  ${result.paidPackEligible ? "yes" : "no (buy any pack from $19.90 at https://seeli.ai/pricing)"}`,
    );
  }
  lines.push(`Pricing:          ${result.pricingInfoUrl}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

function printJobOutput(result: SeeliJobResult, jsonMode: boolean): void {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const lines: string[] = [
    `Job ID:           ${result.jobId}`,
    `Kind:             ${result.jobKind}`,
    `Status:           ${result.status}`,
  ];
  if (result.model) lines.push(`Model:            ${result.model}`);
  if (result.mode) lines.push(`Mode/Res:         ${result.mode}`);
  if (result.durationSeconds !== undefined) {
    lines.push(`Duration:         ${result.durationSeconds}s`);
  }
  if (result.creditsCharged !== undefined) {
    lines.push(`Credits charged:  ${result.creditsCharged} cr`);
  } else if (result.creditsReserved !== undefined) {
    lines.push(`Credits reserved: ${result.creditsReserved} cr`);
  }
  if (result.referenceAssetId) {
    lines.push(`Reference asset:  ${result.referenceAssetId}`);
  }
  if (result.workspaceUrl) {
    lines.push(`Workspace URL:    ${result.workspaceUrl}`);
  }
  if (result.media?.imageUrl) lines.push(`Image URL:        ${result.media.imageUrl}`);
  if (result.media?.videoUrl) lines.push(`Video URL:        ${result.media.videoUrl}`);
  if (result.media?.audioUrl) lines.push(`Audio URL:        ${result.media.audioUrl}`);
  if (result.media?.srtUrl) lines.push(`SRT URL:          ${result.media.srtUrl}`);
  if (result.media?.vttUrl) lines.push(`VTT URL:          ${result.media.vttUrl}`);
  if (result.savedOutput) {
    lines.push(`Saved output:     ${result.savedOutput.path} (${result.savedOutput.bytes} bytes)`);
  }
  if (result.savedSubtitle) {
    lines.push(
      `Saved subtitle:   ${result.savedSubtitle.path} (${result.savedSubtitle.bytes} bytes)`,
    );
  }
  if (result.shots && result.shots.length > 0) {
    lines.push(`Shots (${result.shots.length}):`);
    for (const shot of result.shots) {
      lines.push(
        `  #${shot.number} [${shot.durationSeconds}s · ${shot.model} · ${shot.resolution}${shot.estimatedCredits !== undefined ? ` · ~${shot.estimatedCredits} cr` : ""}] ${shot.summary}`,
      );
    }
  }
  if (result.errorCode || result.errorDetail) {
    lines.push(
      `Failure:          ${[result.errorCode, result.errorDetail].filter(Boolean).join(" — ")} (failed runs auto-refund 100%)`,
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

// Run when executed directly as CLI binary (supports symlinks via npx / npm bin)
function isDirectExecution(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) {
        process.exitCode = code;
      }
    })
    .catch((err) => {
      process.stderr.write(
        `Fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exitCode = 1;
    });
}
