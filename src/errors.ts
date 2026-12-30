export interface SeeliErrorDetails {
  code: string;
  httpStatus?: number;
  requiredCredits?: number;
  availableCredits?: number;
  pricingInfoUrl?: string;
  accountUrl?: string;
  studioUrl?: string;
  retryAfterSeconds?: number;
  rawMessage?: string;
}

export const SEELI_PRICING_URL = "https://seeli.ai/pricing";
export const SEELI_ACCOUNT_URL = "https://seeli.ai/account";
export const SEELI_APP_URL = "https://seeli.ai/app";

export class SeeliApiError extends Error {
  readonly code: string;
  readonly httpStatus?: number;
  readonly details: SeeliErrorDetails;

  constructor(message: string, details: SeeliErrorDetails) {
    super(message);
    this.name = "SeeliApiError";
    this.code = details.code;
    this.httpStatus = details.httpStatus;
    this.details = {
      pricingInfoUrl: SEELI_PRICING_URL,
      accountUrl: SEELI_ACCOUNT_URL,
      studioUrl: SEELI_APP_URL,
      ...details,
    };
  }

  toStructuredObject(): Record<string, unknown> {
    return {
      error: this.code,
      message: this.message,
      ...(this.httpStatus !== undefined ? { httpStatus: this.httpStatus } : {}),
      ...(this.details.requiredCredits !== undefined
        ? { requiredCredits: this.details.requiredCredits }
        : {}),
      ...(this.details.availableCredits !== undefined
        ? { availableCredits: this.details.availableCredits }
        : {}),
      ...(this.details.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: this.details.retryAfterSeconds }
        : {}),
      pricingInfoUrl: this.details.pricingInfoUrl ?? SEELI_PRICING_URL,
      accountUrl: this.details.accountUrl ?? SEELI_ACCOUNT_URL,
      studioUrl: this.details.studioUrl ?? SEELI_APP_URL,
    };
  }
}

export function createFriendlySeeliError(input: {
  code?: string;
  httpStatus?: number;
  rawMessage?: string;
  requiredCredits?: number;
  availableCredits?: number;
  pricingInfoUrl?: string;
  retryAfterSeconds?: number;
}): SeeliApiError {
  const code = normalizeErrorCode(input.code, input.httpStatus, input.rawMessage);
  const pricingUrl = input.pricingInfoUrl || SEELI_PRICING_URL;

  switch (code) {
    case "paid_pack_required":
      return new SeeliApiError(
        `Paid API/MCP generation requires at least one purchased never-expiring credit pack (starting at $19.90 / 1,500 credits, zero monthly subscription, automatic 100% refund on failed jobs). ` +
          `Get a pack at ${pricingUrl} or manage API keys at ${SEELI_ACCOUNT_URL}. ` +
          `Good news: 0-credit tools (seeli_quote_and_balance, seeli_plan_video_ad, seeli_get_job_status) work immediately right now, and your 100 free welcome credits can be used in Web Studio at ${SEELI_APP_URL}.`,
        {
          code,
          httpStatus: input.httpStatus ?? 402,
          pricingInfoUrl: pricingUrl,
          accountUrl: SEELI_ACCOUNT_URL,
          studioUrl: SEELI_APP_URL,
          rawMessage: input.rawMessage,
        },
      );

    case "insufficient_credits": {
      const creditNote =
        input.requiredCredits !== undefined && input.availableCredits !== undefined
          ? ` Required: ${input.requiredCredits} credits, available: ${input.availableCredits} credits.`
          : input.requiredCredits !== undefined
            ? ` Required: ${input.requiredCredits} credits.`
            : "";
      return new SeeliApiError(
        `Insufficient Seeli credits for this job.${creditNote} ` +
          `Top up with a one-time never-expiring credit pack (from $19.90 / 1,500 credits, zero subscription) at ${pricingUrl} or check your wallet at ${SEELI_ACCOUNT_URL}. ` +
          `0-credit quoting (seeli_quote_and_balance) and storyboard planning (seeli_plan_video_ad) remain available immediately.`,
        {
          code,
          httpStatus: input.httpStatus ?? 402,
          requiredCredits: input.requiredCredits,
          availableCredits: input.availableCredits,
          pricingInfoUrl: pricingUrl,
          accountUrl: SEELI_ACCOUNT_URL,
          studioUrl: SEELI_APP_URL,
          rawMessage: input.rawMessage,
        },
      );
    }

    case "missing_api_key":
      return new SeeliApiError(
        `SEELI_API_KEY is required for this operation. Create a static API key (sk_seeli_...) at ${SEELI_ACCOUNT_URL} and set SEELI_API_KEY in your environment. ` +
          `Tip: anonymous 0-credit pricing quotes work without an API key via seeli_quote_and_balance or "seeli-mcp quote".`,
        {
          code,
          httpStatus: 401,
          accountUrl: SEELI_ACCOUNT_URL,
          pricingInfoUrl: pricingUrl,
          rawMessage: input.rawMessage,
        },
      );

    case "invalid_api_key":
      return new SeeliApiError(
        `Invalid, revoked, or unverified Seeli API key. Verify SEELI_API_KEY (format sk_seeli_...) or generate a new key with a verified email at ${SEELI_ACCOUNT_URL}. ` +
          `Anonymous 0-credit pricing quotes still work without a key.`,
        {
          code,
          httpStatus: input.httpStatus ?? 401,
          accountUrl: SEELI_ACCOUNT_URL,
          pricingInfoUrl: pricingUrl,
          rawMessage: input.rawMessage,
        },
      );

    case "api_key_job_limit_exceeded":
      return new SeeliApiError(
        `This job exceeds your API key's per-job credit cap (max_credits_per_job). Lower the resolution/duration or raise your per-job limit at ${SEELI_ACCOUNT_URL}.`,
        {
          code,
          httpStatus: input.httpStatus ?? 403,
          accountUrl: SEELI_ACCOUNT_URL,
          rawMessage: input.rawMessage,
        },
      );

    case "api_key_daily_limit_exceeded":
      return new SeeliApiError(
        `This API key reached its daily UTC credit limit (max_credits_per_day). Wait for the 00:00 UTC reset or raise the daily limit at ${SEELI_ACCOUNT_URL}. Failed runs never count against your daily cap.`,
        {
          code,
          httpStatus: input.httpStatus ?? 429,
          accountUrl: SEELI_ACCOUNT_URL,
          rawMessage: input.rawMessage,
        },
      );

    case "api_key_route_forbidden":
      return new SeeliApiError(
        `Static API keys cannot access browser session-only routes (auth, checkout, API key management). Perform that action in your browser at ${SEELI_ACCOUNT_URL}.`,
        {
          code,
          httpStatus: input.httpStatus ?? 403,
          accountUrl: SEELI_ACCOUNT_URL,
          rawMessage: input.rawMessage,
        },
      );

    case "rate_limited": {
      const waitHint =
        input.retryAfterSeconds !== undefined
          ? ` Retry after ${input.retryAfterSeconds} seconds.`
          : " Back off briefly and retry.";
      return new SeeliApiError(
        `Seeli rate limit reached.${waitHint} You can inspect or tune your key's per-minute rate limit at ${SEELI_ACCOUNT_URL}.`,
        {
          code,
          httpStatus: input.httpStatus ?? 429,
          retryAfterSeconds: input.retryAfterSeconds,
          accountUrl: SEELI_ACCOUNT_URL,
          rawMessage: input.rawMessage,
        },
      );
    }

    case "input_not_allowed":
      return new SeeliApiError(
        `Input prompt or media did not pass Seeli safety checks. Revise the input and retry; 0 credits were charged.`,
        {
          code,
          httpStatus: input.httpStatus ?? 422,
          rawMessage: input.rawMessage,
        },
      );

    case "request_in_progress":
      return new SeeliApiError(
        `An idempotent request with this requestKey is already admitting or running. Poll seeli_get_job_status instead of submitting a duplicate job.`,
        {
          code,
          httpStatus: input.httpStatus ?? 409,
          rawMessage: input.rawMessage,
        },
      );

    case "job_not_found":
      return new SeeliApiError(
        `Job not found for this account. Verify both jobId and jobKind match the original submission response.`,
        {
          code,
          httpStatus: input.httpStatus ?? 404,
          rawMessage: input.rawMessage,
        },
      );

    case "invalid_quote":
    case "invalid_settings":
    case "invalid_video_settings":
      return new SeeliApiError(
        `Invalid model, resolution, duration, or parameter combination${input.rawMessage ? `: ${input.rawMessage}` : "."} Check exact supported options via seeli_quote_and_balance (0 credits).`,
        {
          code,
          httpStatus: input.httpStatus ?? 400,
          rawMessage: input.rawMessage,
        },
      );

    case "provider_unavailable":
      return new SeeliApiError(
        `The upstream AI provider is temporarily unavailable. 0 credits were charged; retry shortly or switch to another model (e.g., happywan or seedance26-flash).`,
        {
          code,
          httpStatus: input.httpStatus ?? 503,
          rawMessage: input.rawMessage,
        },
      );

    default:
      return new SeeliApiError(
        input.rawMessage
          ? `Seeli API error (${code}): ${input.rawMessage}`
          : `Seeli API request failed (${code}${input.httpStatus ? `, HTTP ${input.httpStatus}` : ""}).`,
        {
          code,
          httpStatus: input.httpStatus,
          requiredCredits: input.requiredCredits,
          availableCredits: input.availableCredits,
          pricingInfoUrl: pricingUrl,
          rawMessage: input.rawMessage,
        },
      );
  }
}

function normalizeErrorCode(
  code?: string,
  httpStatus?: number,
  rawMessage?: string,
): string {
  if (code && code.trim()) {
    return code.trim();
  }
  const lower = (rawMessage ?? "").toLowerCase();
  if (lower.includes("paid_pack_required") || lower.includes("paid credit pack")) {
    return "paid_pack_required";
  }
  if (lower.includes("insufficient_credits") || lower.includes("insufficient credits")) {
    return "insufficient_credits";
  }
  if (lower.includes("invalid_api_key") || httpStatus === 401) {
    return "invalid_api_key";
  }
  if (lower.includes("api_key_job_limit_exceeded")) {
    return "api_key_job_limit_exceeded";
  }
  if (lower.includes("api_key_daily_limit_exceeded")) {
    return "api_key_daily_limit_exceeded";
  }
  if (lower.includes("api_key_route_forbidden")) {
    return "api_key_route_forbidden";
  }
  if (lower.includes("rate_limited") || httpStatus === 429) {
    return "rate_limited";
  }
  if (lower.includes("input_not_allowed")) {
    return "input_not_allowed";
  }
  if (lower.includes("request_in_progress") || httpStatus === 409) {
    return "request_in_progress";
  }
  if (lower.includes("job_not_found") || httpStatus === 404) {
    return "job_not_found";
  }
  if (httpStatus === 503) {
    return "provider_unavailable";
  }
  return "seeli_api_error";
}
