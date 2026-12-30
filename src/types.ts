export const DEFAULT_BASE_URL = "https://seeli.ai";
export const PACKAGE_NAME = "seeli-mcp";
export const PACKAGE_VERSION = "0.1.0";

export const QUOTE_MODES = [
  "video_to_audio",
  "video_dubbing",
  "upscale",
  "flash",
  "pro",
  "happywan",
  "minimax-h3",
  "seedance26",
  "seedance26-flash",
  "clone",
  "seedream-5.5",
  "seedream-5.0-pro",
  "qwen-image-3",
  "qwen-image-3-pro",
  "nano-banana-3",
  "speech_tts",
] as const;

export type QuoteMode = (typeof QUOTE_MODES)[number];

export const QUOTE_RESOLUTIONS = [
  "480p",
  "720p",
  "768p",
  "1080p",
  "2k",
  "4k",
  "1K",
  "1.5K",
  "2K",
  "4K",
] as const;

export type QuoteResolution = (typeof QUOTE_RESOLUTIONS)[number];

export const IMAGE_MODELS = [
  "seedream-5.5",
  "nano-banana-3",
  "qwen-image-3",
  "qwen-image-3-pro",
] as const;

export type ImageModel = (typeof IMAGE_MODELS)[number];

export const IMAGE_RESOLUTIONS = ["1K", "1.5K", "2K", "4K"] as const;
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number];

export const IMAGE_RATIOS = [
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "3:2",
  "2:3",
  "21:9",
] as const;
export type ImageRatio = (typeof IMAGE_RATIOS)[number];

export const VIDEO_MODELS = [
  "happywan",
  "seedance26-flash",
  "minimax-h3",
] as const;
export type VideoModel = (typeof VIDEO_MODELS)[number];

export const VIDEO_RESOLUTIONS = ["480p", "720p", "768p", "1080p", "2k"] as const;
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];

export const VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
export type VideoRatio = (typeof VIDEO_RATIOS)[number];

export const TTS_FORMATS = ["mp3", "wav"] as const;
export type TtsFormat = (typeof TTS_FORMATS)[number];

export const JOB_KINDS = [
  "director_plan",
  "audio_studio",
  "video_upscale",
  "video_generate",
  "image_task",
  "speech_tts",
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export interface SeeliClientOptions {
  apiKey?: string;
  baseUrl?: string;
  pollIntervalMs?: number;
  defaultTimeoutSeconds?: number;
  fetchImpl?: typeof fetch;
}

export interface QuoteAndBalanceInput {
  mode?: QuoteMode;
  durationSeconds?: number;
  resolution?: QuoteResolution;
  referenceCount?: number;
}

export interface QuoteAndBalanceResult {
  authenticated: boolean;
  mode?: string;
  model?: string;
  resolution?: string;
  durationSeconds?: number;
  requiredCredits?: number;
  availableCredits?: number;
  reservedCredits?: number;
  paidPackEligible?: boolean;
  pricingInfoUrl: string;
}

export interface GenerateImageInput {
  prompt: string;
  model?: ImageModel;
  resolution?: ImageResolution;
  ratio?: ImageRatio;
  transparent?: boolean;
  reference_image_path?: string;
  output_path?: string;
  wait?: boolean;
  timeout_seconds?: number;
  requestKey?: string;
}

export interface GenerateSpeechTtsInput {
  text: string;
  speaker?: string;
  format?: TtsFormat;
  speechRate?: number;
  enableTimestamp?: boolean;
  output_path?: string;
  subtitle_path?: string;
  requestKey?: string;
}

export interface GenerateVideoInput {
  prompt: string;
  model?: VideoModel;
  durationSeconds?: number;
  resolution?: VideoResolution;
  ratio?: VideoRatio;
  generateAudio?: boolean;
  reference_image_path?: string;
  output_path?: string;
  wait?: boolean;
  timeout_seconds?: number;
  requestKey?: string;
}

export interface PlanVideoAdInput {
  brief: string;
  language?: "en" | "zh";
  wait?: boolean;
  timeout_seconds?: number;
  requestKey?: string;
}

export interface GetJobStatusInput {
  jobId: string;
  jobKind: JobKind;
  output_path?: string;
  subtitle_path?: string;
}

export interface SavedArtifactInfo {
  path: string;
  bytes: number;
  contentType?: string;
}

export interface JobMediaUrls {
  imageUrl?: string;
  videoUrl?: string;
  audioUrl?: string;
  srtUrl?: string;
  vttUrl?: string;
}

export interface StoryboardShot {
  number: number;
  durationSeconds: number;
  summary: string;
  model: string;
  resolution: string;
  estimatedCredits?: number;
}

export interface SeeliJobResult {
  jobId: string;
  jobKind: JobKind;
  status: string;
  stage?: string;
  mode?: string;
  model?: string;
  durationSeconds?: number;
  creditsReserved?: number;
  creditsCharged?: number;
  refundedCredits?: number;
  estimatedCredits?: number;
  workspaceId?: string;
  workspaceUrl?: string;
  studioUrl?: string;
  referenceAssetId?: string;
  shots?: StoryboardShot[];
  clarification?: string;
  errorCode?: string | null;
  errorDetail?: string | null;
  media?: JobMediaUrls;
  savedOutput?: SavedArtifactInfo;
  savedSubtitle?: SavedArtifactInfo;
}

export interface UploadedAsset {
  id: string;
  mime: string;
  width: number;
  height: number;
  expiresAt: number;
}
