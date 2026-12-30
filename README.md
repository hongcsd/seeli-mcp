# seeli-mcp

[![CI](https://github.com/hongcsd/seeli-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/hongcsd/seeli-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)

Official lightweight **Model Context Protocol (MCP) server & CLI** for [Seeli.ai](https://seeli.ai) — generate native-audio AI videos, 1K–4K transparent PNG images, commercial voiceovers with SRT/VTT subtitles, and 0-credit video storyboards directly from **Claude Code, Cursor, Codex CLI, Windsurf, Claude Desktop**, or your terminal.

- **Remote Streamable HTTP MCP**: `https://seeli.ai/mcp` (zero local install; supports static API keys & OAuth 2.1)
- **Local stdio MCP & CLI**: `npx -y seeli-mcp` (adds automatic local reference image upload & direct save-to-disk for generated PNG/MP3/SRT/MP4 files)
- **Developer Docs**: [https://seeli.ai/developers](https://seeli.ai/developers) · [llms.txt](https://seeli.ai/llms.txt) · [llms-full.txt](https://seeli.ai/llms-full.txt)

---

## Why Seeli MCP?

1. **Multi-Model Studio in One Non-Expiring Wallet**
   - **Video (Native Audio)**: Alibaba **HappyWan 45s** (`happywan`), ByteDance **Seedance 2.6 Flash** (`seedance26-flash`), MiniMax **H3 32 kHz Stereo** (`minimax-h3`).
   - **Images (up to 4K + Native RGBA)**: ByteDance **Seedream 5.5** (`seedream-5.5`), Google **Nano Banana 3** (`nano-banana-3`), Alibaba **Qwen-Image 3.0 & 3.0 Pro** (`qwen-image-3`, `qwen-image-3-pro`).
   - **Voiceover & Subtitles**: ByteDance **Seed-TTS 3.0** (22 EN/ZH voices + timed `.srt` & `.vtt` subtitles at 5 credits/run).
2. **Pay-As-You-Go, Zero Monthly Subscription**
   - One-time USD credit packs starting at **$19.90 (1,500 never-expiring credits)** up to **$199.90 (24,000 credits)**. No recurring billing, no monthly credit resets.
3. **100% Automatic Refund on Failure (0 Credits Charged)**
   - Every paid job uses atomic credit reserve → capture/release. Upstream errors, timeouts, or content-moderation blocks automatically release 100% of reserved credits and never count against daily API key limits.
4. **Built for Real Agent & Repo Workflows**
   - Upload a local reference photo (`reference_image_path`) automatically via `/api/assets` and save generated `.png`, `.mp3`, `.srt`/`.vtt`, or `.mp4` assets straight into your project folder (`output_path`).
   - Check exact costs anonymously for **0 credits** before spending a single credit.

---

## Quick Setup (1-Minute Copy-Paste)

> **API Key**: Create a static API key (`sk_seeli_...`) with a verified email at [https://seeli.ai/account](https://seeli.ai/account).
> You can also test `seeli_quote_and_balance` and `seeli-mcp quote` right now with **no API key** and **0 credits**.

### Claude Code

**Option A — Remote Streamable HTTP MCP (zero local install):**

```bash
claude mcp add --transport http seeli https://seeli.ai/mcp \
  --header "Authorization: Bearer sk_seeli_YOUR_API_KEY"
```

**Option B — Local stdio MCP (enables local `reference_image_path` upload & `output_path` file saving):**

```bash
claude mcp add seeli -e SEELI_API_KEY=sk_seeli_YOUR_API_KEY -- npx -y seeli-mcp
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "seeli": {
      "command": "npx",
      "args": ["-y", "seeli-mcp"],
      "env": {
        "SEELI_API_KEY": "sk_seeli_YOUR_API_KEY"
      }
    }
  }
}
```

*(Or use remote HTTP directly with `"url": "https://seeli.ai/mcp"` and `"headers": { "Authorization": "Bearer sk_seeli_YOUR_API_KEY" }`.)*

### OpenAI Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.seeli]
url = "https://seeli.ai/mcp"
bearer_token_env_var = "SEELI_API_KEY"
```

```bash
export SEELI_API_KEY="sk_seeli_YOUR_API_KEY"
```

For local file upload & save-to-disk in Codex CLI:

```toml
[mcp_servers.seeli]
command = "npx"
args = ["-y", "seeli-mcp"]

[mcp_servers.seeli.env]
SEELI_API_KEY = "sk_seeli_YOUR_API_KEY"
```

### Claude Desktop / Windsurf / Cline

```json
{
  "mcpServers": {
    "seeli": {
      "command": "npx",
      "args": ["-y", "seeli-mcp"],
      "env": {
        "SEELI_API_KEY": "sk_seeli_YOUR_API_KEY"
      }
    }
  }
}
```

### ChatGPT Remote MCP Connector (OAuth 2.1)

1. Open **ChatGPT Settings → Connectors / Developer Mode** and add a new Remote MCP Server.
2. Enter Server URL: `https://seeli.ai/mcp`.
3. Select **OAuth** (auto-discovers `https://seeli.ai/.well-known/oauth-protected-resource`) and authorize your Seeli account.

Need a snippet from your terminal? Run:

```bash
npx -y seeli-mcp config --client claude
npx -y seeli-mcp config --client cursor
npx -y seeli-mcp config --client codex
npx -y seeli-mcp config --client chatgpt
```

---

## MCP Tools & Credit Rate Cheat Sheet

Running `npx -y seeli-mcp` with no subcommand starts the local **stdio MCP server** exposing 6 core tools:

| Tool | Credits | Auth | Key Capabilities |
| --- | --- | --- | --- |
| `seeli_quote_and_balance` | **0 cr** | Optional | Deterministic credit quote for all 16 Seeli modes. With `SEELI_API_KEY`, also returns `availableCredits`, `reservedCredits`, and `paidPackEligible`. |
| `seeli_plan_video_ad` | **0 cr** | API Key (unpaid OK) | Turns a product URL or brief into an editable multi-shot storyboard with per-shot credit estimates in Seeli Studio. |
| `seeli_generate_image` | **8–45 cr** | Paid pack | `seedream-5.5` (8/10/20 cr), `nano-banana-3` (12/25/45 cr up to 4K + native RGBA), `qwen-image-3` (10/12 cr), `qwen-image-3-pro` (15/25 cr). Supports `transparent`, local `reference_image_path` upload, polling, and `output_path` save. |
| `seeli_generate_speech_tts` | **5 cr** | Paid pack | Seed-TTS 3.0 English & Chinese voiceover (22 voices, MP3/WAV) + timed `.srt`/`.vtt` subtitles. Optional `output_path` & `subtitle_path`. |
| `seeli_generate_video` | **50–220+ cr** | Paid pack | Native-audio MP4 via `happywan` (5s–45s, 50/100/200 cr per 5s), `seedance26-flash` (4s–30s, 60/100/220 cr per 5s), or `minimax-h3` (4s–15s 32 kHz stereo, 70/115 cr per 5s). Supports local first-frame `reference_image_path`, `wait`, and `output_path`. |
| `seeli_get_job_status` | **0 cr** | API Key | Polls any async job (`image_task`, `video_generate`, `director_plan`, `speech_tts`, `audio_studio`, `video_upscale`) and optionally downloads the artifact directly to `output_path`. |

### One-Time Never-Expiring Credit Packs

| Pack | One-Time USD | Credits | Effective Rate | Example Capacity |
| --- | --- | --- | --- | --- |
| Starter (`starter`) | **$19.90** | 1,500 cr | $0.0133/cr | 25 × 5s Seedance 2.6 Flash (480p) or 187 × 1K images |
| Standard (`pro`) | **$49.90** | 5,000 cr | $0.0100/cr | 83 × 5s clips or 625 × 1K images |
| Max (`max`) | **$99.90** | 11,000 cr | $0.0091/cr | 183 × 5s clips or 1,375 × 1K images |
| Ultra (`ultra`) | **$199.90** | 24,000 cr | $0.0083/cr | 400 × 5s clips or 3,000 × 1K images |

---

## Local File Upload & Save-to-Disk Examples

### Inside Claude Code / Cursor (Natural Language → MCP Tool Call)

> "First quote a 1K transparent PNG with `nano-banana-3`, then edit `./assets/bottle.png` onto a sunlit marble table and save the transparent result to `./public/hero-bottle.png`."

Behind the scenes, `seeli_generate_image`:
1. Uploads `./assets/bottle.png` to `POST /api/assets?mode=edit&model=nano-banana-3`.
2. Creates a price-locked quote (`POST /api/quotes`) and submits the task (`POST /api/tasks`) with an idempotency key.
3. Polls until completion and saves the verified PNG directly to `./public/hero-bottle.png`.

### CLI Subcommands (Humans & Shell Scripts)

```bash
# 1. Anonymous 0-credit model quote (no API key required)
npx -y seeli-mcp quote --mode happywan --seconds 5 --resolution 720p

# 2. Check live wallet balance & paid-pack status (0 credits)
export SEELI_API_KEY="sk_seeli_YOUR_API_KEY"
npx -y seeli-mcp balance

# 3. Generate a transparent 1K PNG (optional local --ref edit & --out save)
npx -y seeli-mcp image \
  --prompt "Matte black espresso machine isolated on transparent background, studio rim light" \
  --model nano-banana-3 \
  --resolution 1K \
  --transparent \
  --out ./espresso.png

# 4. Synthesize Seed-TTS 3.0 voiceover (5 cr) + save MP3 & SRT subtitles
npx -y seeli-mcp tts \
  --text "Meet Seeli: one non-expiring credit wallet for AI video, images, and audio." \
  --speaker en_female_commercial_warm \
  --out ./voice.mp3 \
  --srt ./voice.srt

# 5. Generate a 5s 720p native-audio MP4 video (optional first-frame --ref)
npx -y seeli-mcp video \
  --prompt "Slow macro dolly-in across a ceramic pour-over coffee dripper at sunrise, soft steam rising" \
  --tier seedance26-flash \
  --seconds 5 \
  --resolution 720p \
  --out ./clip.mp4

# 6. Draft a 0-credit multi-shot video storyboard (works on unpaid accounts too)
npx -y seeli-mcp plan --brief "15-second launch ad for a titanium travel coffee grinder"
```

Add `--json` to any CLI command for machine-readable JSON output.

---

## Safety, Anti-Abuse & Zero-Charge-on-Failure Guarantees

- **100% Automatic Failure Refunds**: Credits are captured only after generated output passes integrity and safety verification. Any failed, timed-out, or moderation-blocked job automatically returns 100% of reserved credits (0 credits charged) and does not count against daily API key limits.
- **Per-Key Spend & Rate Guardrails**: Create up to 5 active static keys (`sk_seeli_...`) at [https://seeli.ai/account](https://seeli.ai/account) with configurable `max_credits_per_job` (default 200 cr), `max_credits_per_day` (default 1,000 cr/day UTC), `rate_limit_per_min` (default 30 req/min), and one-click revocation.
- **Welcome-Credit Anti-Abuse Protection**: New accounts receive 100 free credits for interactive testing in Web Studio ([https://seeli.ai/app](https://seeli.ai/app)). Paid static-API-key generation unlocks immediately upon purchasing any never-expiring credit pack starting at **$19.90 / 1,500 credits** ([https://seeli.ai/pricing](https://seeli.ai/pricing)). Meanwhile, **0-credit discovery & planning tools (`seeli_quote_and_balance`, `seeli_plan_video_ad`, `seeli_get_job_status`) work immediately on every account**.
- **Environment Variables**:
  - `SEELI_API_KEY`: Your `sk_seeli_...` key (required for authenticated/paid calls; optional for anonymous quotes).
  - `SEELI_BASE_URL`: Optional origin override (defaults to `https://seeli.ai`).

---

## Development

```bash
npm install
npm run typecheck
npm test
```

All tests run locally against an in-process Mock HTTP Server ($0 external spend).

---

## Resources & Support

- **Developer Documentation**: [https://seeli.ai/developers](https://seeli.ai/developers)
- **Machine-Readable Index (`llms.txt`)**: [https://seeli.ai/llms.txt](https://seeli.ai/llms.txt)
- **Full Technical & Pricing Manual (`llms-full.txt`)**: [https://seeli.ai/llms-full.txt](https://seeli.ai/llms-full.txt)
- **Pricing & Credit Packs**: [https://seeli.ai/pricing](https://seeli.ai/pricing)
- **API Keys & Account Settings**: [https://seeli.ai/account](https://seeli.ai/account)
- **Support**: support@seeli.ai

*Seeli.ai is an independent creative studio and API/MCP gateway. It is not affiliated with, endorsed by, or an official developer portal of ByteDance, Alibaba Cloud, MiniMax, or Google.*

## License

[MIT](./LICENSE)
