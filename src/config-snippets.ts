export const SUPPORTED_CONFIG_CLIENTS = [
  "claude",
  "cursor",
  "codex",
  "chatgpt",
  "claude-desktop",
  "windsurf",
] as const;

export type ConfigClient = (typeof SUPPORTED_CONFIG_CLIENTS)[number];

export function renderClientConfig(
  client: ConfigClient,
  options?: { transport?: "stdio" | "http"; apiKeyPlaceholder?: string },
): string {
  const placeholder = options?.apiKeyPlaceholder || "sk_seeli_YOUR_API_KEY";
  const transport = options?.transport;

  switch (client) {
    case "claude": {
      if (transport === "stdio") {
        return [
          "# Claude Code — Local stdio MCP (supports local reference upload & saving files to disk)",
          `claude mcp add seeli -e SEELI_API_KEY=${placeholder} -- npx -y seeli-mcp`,
        ].join("\n");
      }
      return [
        "# Claude Code — Option A: Remote Streamable HTTP MCP (zero local install)",
        `claude mcp add --transport http seeli https://seeli.ai/mcp \\`,
        `  --header "Authorization: Bearer ${placeholder}"`,
        "",
        "# Claude Code — Option B: Local stdio MCP (adds local reference_image_path upload & output_path file saving)",
        `claude mcp add seeli -e SEELI_API_KEY=${placeholder} -- npx -y seeli-mcp`,
      ].join("\n");
    }

    case "cursor": {
      if (transport === "http") {
        return JSON.stringify(
          {
            mcpServers: {
              seeli: {
                url: "https://seeli.ai/mcp",
                headers: {
                  Authorization: `Bearer ${placeholder}`,
                },
              },
            },
          },
          null,
          2,
        );
      }
      return JSON.stringify(
        {
          mcpServers: {
            seeli: {
              command: "npx",
              args: ["-y", "seeli-mcp"],
              env: {
                SEELI_API_KEY: placeholder,
              },
            },
          },
        },
        null,
        2,
      );
    }

    case "codex": {
      if (transport === "stdio") {
        return [
          "# ~/.codex/config.toml (Local stdio MCP with local file upload & save)",
          "[mcp_servers.seeli]",
          'command = "npx"',
          'args = ["-y", "seeli-mcp"]',
          "",
          "[mcp_servers.seeli.env]",
          `SEELI_API_KEY = "${placeholder}"`,
        ].join("\n");
      }
      return [
        "# ~/.codex/config.toml (Remote Streamable HTTP MCP)",
        "[mcp_servers.seeli]",
        'url = "https://seeli.ai/mcp"',
        'bearer_token_env_var = "SEELI_API_KEY"',
        "",
        "# Or local stdio MCP (adds local reference_image_path upload & output_path save):",
        "# [mcp_servers.seeli]",
        '# command = "npx"',
        '# args = ["-y", "seeli-mcp"]',
        "#",
        "# Then export your API key:",
        `# export SEELI_API_KEY="${placeholder}"`,
      ].join("\n");
    }

    case "chatgpt": {
      return [
        "# ChatGPT Remote MCP Connector (OAuth 2.1 + PKCE)",
        "1. Open ChatGPT Settings -> Connectors / Developer Mode -> Add Remote MCP Server",
        "2. Server URL: https://seeli.ai/mcp",
        "3. Authentication: OAuth (auto-discovers https://seeli.ai/.well-known/oauth-protected-resource)",
        "4. Sign in to Seeli and approve scopes (mcp:tools, image:write, video:write, audio:write)",
        "",
        "Docs: https://seeli.ai/developers · Full spec: https://seeli.ai/llms-full.txt",
      ].join("\n");
    }

    case "claude-desktop":
    case "windsurf": {
      return JSON.stringify(
        {
          mcpServers: {
            seeli: {
              command: "npx",
              args: ["-y", "seeli-mcp"],
              env: {
                SEELI_API_KEY: placeholder,
              },
            },
          },
        },
        null,
        2,
      );
    }
  }
}
