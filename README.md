# CMS Core — Modular Headless CMS & Application Platform

[![CI Pipeline](https://github.com/kaan35/cms-core/actions/workflows/ci.yml/badge.svg)](https://github.com/kaan35/cms-core/actions/workflows/ci.yml)
[![CodeQL](https://github.com/kaan35/cms-core/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/kaan35/cms-core/actions/workflows/github-code-scanning/codeql)
[![Dependabot Updates](https://github.com/kaan35/cms-core/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/kaan35/cms-core/actions/workflows/dependabot/dependabot-updates)
[![Release](https://github.com/kaan35/cms-core/actions/workflows/release.yml/badge.svg)](https://github.com/kaan35/cms-core/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D26-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?style=flat&logo=fastify)](https://fastify.dev)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat&logo=next.js)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat&logo=react&logoColor=black)](https://react.dev)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![Zod](https://img.shields.io/badge/Zod-4-3E67B1?style=flat&logo=zod&logoColor=white)](https://zod.dev)
[![MongoDB](https://img.shields.io/badge/MongoDB-8-47A248?style=flat&logo=mongodb&logoColor=white)](https://www.mongodb.com)
[![Redis](https://img.shields.io/badge/Redis-8-DC382D?style=flat&logo=redis&logoColor=white)](https://redis.io)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=flat&logo=docker&logoColor=white)](https://www.docker.com/)

A modular, plugin-based headless CMS and application starter. Run it as a **full website** with a public Next.js frontend, or as a **lightweight private admin panel** with only the plugins you need.

Each project is a small folder (`.env` + `docker-compose.yml`) that runs prebuilt images, so the platform is maintained and upgraded centrally instead of being copied into every project.

## Table of Contents

- [Features](#features)
- [Plugins](#plugins)
- [Screenshots](#screenshots)
- [Getting Started](#getting-started)
- [Creating Projects (`cms new`)](#creating-projects-cms-new)
- [Selecting Plugins (`PLUGINS`)](#selecting-plugins-plugins)
- [Architecture](#architecture)
- [Web Client Blocks](#web-client-blocks)
- [AI Agent Integration (MCP)](#ai-agent-integration-mcp)
- [Security](#security)
- [Testing & Commands](#testing--commands)
- [Deployment](#deployment)
- [License](#license)

## Features

- 🧩 **Modular plugins** — enable only what each project needs (`pages`, `blog`, `forms`, `media`, `vault`, `mcp`).
- 🤖 **AI-agent ready (MCP)** — coding assistants can draft pages and posts through scoped tokens.
- 🔐 **Zero-knowledge vault** — secrets are encrypted in the browser; the server only stores ciphertext.
- 🛡️ **Secure by default** — RBAC, CSRF protection, Zod validation on every input and hardened containers.
- 📊 **Audit logs** — filterable activity history for users and AI agents (`success`, `access_denied`, `error`).
- 📁 **Native Excel & CSV export** — zero-dependency `.xlsx` generation using Node's built-in `zlib`.
- 🐳 **Dev & prod Docker stacks** — hot-reload containers locally, ~180 MB standalone images in production.

## Plugins

| Plugin          | What it does                                                                          |
| :-------------- | :------------------------------------------------------------------------------------ |
| `plugin-auth`   | Authentication, roles, sessions and scoped API/agent tokens                           |
| `plugin-system` | Audit logs, runtime plugin management and brand settings                              |
| `plugin-pages`  | Block-based page builder, version history and redirects                               |
| `plugin-blog`   | Blog posts, categories, tags and SEO fields                                           |
| `plugin-forms`  | Form builder, built-in captcha and submissions with Excel export                      |
| `plugin-media`  | Image uploads with magic-byte checks and S3/MinIO storage                             |
| `plugin-vault`  | Zero-knowledge password and secret manager                                            |
| `plugin-mcp`    | Remote MCP server for AI coding assistants ([docs](plugins/plugin-mcp/api/README.md)) |

`auth` and `system` are mandatory and always enabled.

## Screenshots

|                    Admin dashboard                    |                      Page builder                       |
| :---------------------------------------------------: | :-----------------------------------------------------: |
| ![Admin dashboard](docs/images/dashboard-preview.png) |     ![Page builder](docs/images/pages-preview.png)      |
|                  **Password vault**                   |          **Public website (client template)**           |
|   ![Password vault](docs/images/vault-preview.png)    | ![Client homepage](docs/images/client-home-preview.png) |

<details>
<summary><b>More screenshots</b> — plugins, forms, blog, media, branding, tokens</summary>

|                        Plugin manager                        |                          Form builder                          |
| :----------------------------------------------------------: | :------------------------------------------------------------: |
|      ![Plugin manager](docs/images/plugins-preview.png)      |         ![Form builder](docs/images/forms-preview.png)         |
|                        **Blog posts**                        |                       **Article editor**                       |
|      ![Blog posts](docs/images/blog-posts-preview.png)       |     ![Article editor](docs/images/blog-editor-preview.png)     |
|                      **Media library**                       |                       **Brand settings**                       |
|       ![Media library](docs/images/media-preview.png)        |      ![Brand settings](docs/images/branding-preview.png)       |
|                    **API & agent tokens**                    |                   **One-click agent setup**                    |
|      ![API tokens](docs/images/mcp-tokens-preview.png)       |    ![Agent setup](docs/images/mcp-token-modal-preview.png)     |
|                    **Vault item details**                    |                 **Contact form with captcha**                  |
|      ![Vault item](docs/images/vault-modal-preview.png)      |    ![Contact form](docs/images/client-contact-preview.png)     |
|                  **Homepage (light mode)**                   |                 **Contact page (light mode)**                  |
| ![Homepage light](docs/images/client-home-light-preview.png) | ![Contact light](docs/images/client-contact-light-preview.png) |

</details>

## Getting Started

**Prerequisites:** Node.js `>= 26`, npm `>= 10`, Docker with Docker Compose.

```bash
git clone https://github.com/kaan35/cms-core.git
cd cms-core
cp .env.example .env
npm run dev   # starts MongoDB, Redis, MinIO, API, admin panel and public client
```

| Service           | URL                                                          | Description                                                      |
| :---------------- | :----------------------------------------------------------- | :--------------------------------------------------------------- |
| Admin panel       | [http://localhost:3002](http://localhost:3002)               | Manage content, plugins, users and settings                      |
| Setup wizard      | [http://localhost:3002/setup](http://localhost:3002/setup)   | Creates the first admin account, then locks permanently          |
| Public website    | [http://localhost:3003](http://localhost:3003)               | Sample Next.js site rendered from page-builder blocks            |
| REST API & health | [http://localhost:3001/health](http://localhost:3001/health) | Fastify backend and health check                                 |
| Swagger UI        | [http://localhost:3001/docs](http://localhost:3001/docs)     | OpenAPI docs generated from Zod schemas (disabled in production) |

## Creating Projects (`cms new`)

The CLI creates a lightweight project folder (`.env`, `docker-compose.yml`, `package.json` and an optional `client/` app) without copying `api/` or `admin/` source code. Projects are created in `./projects/<name>` by default (`--dir` to change it), and ports already in use are replaced with free ones automatically.

```bash
# Private admin panel with the password vault
node cli/bin/cms.js new my-vault --plugins=vault --no-client --yes

# Full website with pages, blog, forms, media and a Next.js client/
node cli/bin/cms.js new my-site --plugins=pages,blog,forms,media --client --yes

# Pin ports explicitly
node cli/bin/cms.js new custom-app --api-port=3101 --admin-port=3102 --mongo-port=27018 --redis-port=6380 --yes

# Interactive wizard
node cli/bin/cms.js new --interactive

# Upgrade an existing project's image tag
node cli/bin/cms.js upgrade latest --dir=./projects/my-site
```

Run `node cli/bin/cms.js --help` for all options (`--env`, `--cms-tag`, `--no-admin`, `--no-auto-update`, …).

## Selecting Plugins (`PLUGINS`)

Set `PLUGINS` in `.env` (or `--plugins` in the CLI) to `full`, `minimal`, or a comma-separated list:

| `PLUGINS`                | Loaded plugins                                                      | Typical use                           |
| :----------------------- | :------------------------------------------------------------------ | :------------------------------------ |
| `full` _(default)_       | `auth`, `system`, `media`, `pages`, `blog`, `forms`, `vault`, `mcp` | Everything enabled                    |
| `minimal`                | `auth`, `system`                                                    | Users, roles and system settings only |
| `vault`                  | `auth`, `system`, `vault`                                           | Standalone private password manager   |
| `pages,blog,forms,media` | `auth`, `system`, `pages`, `blog`, `forms`, `media`                 | Public website without the vault      |

- **Startup validation:** an unknown plugin name stops the server at boot with the list of valid names.
- **Sidebar filtering:** plugins not in `PLUGINS` are marked disabled and hidden from the admin sidebar.
- **Runtime toggles:** loaded plugins can be switched on or off at `/dashboard/plugins`; disabled plugins answer `503`.

## Architecture

```text
cms-core/
├── packages/
│   ├── core/            Fastify 5 server, PluginLoader, HookManager, Redis cache, @cms/core/testing
│   ├── db/              MongoDB 8 adapter implementing IDatabase
│   ├── admin-shell/     Shared React 19 admin UI, dynamic sidebar, form components
│   ├── client-sdk/      Typed API client for frontend apps
│   ├── eslint-config/   Shared ESLint rules
│   └── tsconfig/        Shared TypeScript configuration
├── plugins/plugin-*/    Plugins with api/, admin/ and optional client/ parts
├── api/                 Backend runtime (cms-api image)
├── admin/               Next.js 16 admin panel runtime (cms-admin image)
├── client-template/     Starter Next.js 16 website copied into --client projects
└── cli/                 Scaffolding and upgrade CLI (cms new, cms upgrade)
```

| Layer                               | Distributed as                         | Maintenance                                         |
| :---------------------------------- | :------------------------------------- | :-------------------------------------------------- |
| Core packages & built-in plugins    | Workspace packages                     | Maintained centrally; plugins enabled via `PLUGINS` |
| Backend & admin runtimes            | Docker images (`cms-api`, `cms-admin`) | Pulled by each project, upgraded with `cms upgrade` |
| Public website (`client-template/`) | Starter Next.js app                    | Copied into `--client` projects for customization   |

Plugins don't import each other; they communicate through typed events on `HookManager`, which is also how the audit log captures activity.

## Web Client Blocks

Projects created with `--client` include a Next.js frontend that renders pages built in the admin page builder:

| Block            | Component                  | Description                                         |
| :--------------- | :------------------------- | :-------------------------------------------------- |
| Hero             | `HeroBlock.tsx`            | Full-width or split banner with badge and CTAs      |
| Bento grid       | `BentoGridBlock.tsx`       | Responsive card grid with configurable columns      |
| Rich text        | `TextBlock.tsx`            | Formatted text for articles and documentation pages |
| Media gallery    | `GalleryBlock.tsx`         | Image gallery with lightbox preview                 |
| Blog feed        | `BlogPostsBlock.tsx`       | Recent published posts with tags and reading time   |
| Dynamic form     | `FormBlock.tsx`            | Admin-built forms with validation and captcha       |
| Code showcase    | `CodeShowcaseBlock.tsx`    | Syntax-highlighted code with a copy button          |
| Interactive demo | `InteractiveDemoBlock.tsx` | Client-side challenge and verification widget       |

Brand colors and typography configured in the admin panel apply to the website automatically.

## AI Agent Integration (MCP)

`plugin-mcp` exposes a Model Context Protocol server at `/api/mcp` over Streamable HTTP, with an optional local `stdio` binary. Create a scoped token in **Admin → API & Agent Tokens** (`/dashboard/tokens`); the dialog generates ready-to-paste configs for Cursor, Claude Desktop, GitHub Copilot, Windsurf and Antigravity.

```json
{
  "mcpServers": {
    "cms": {
      "type": "http",
      "url": "http://localhost:3001/api/mcp",
      "headers": { "Authorization": "Bearer cms_token_..." }
    }
  }
}
```

Available tools: `get_system_status`, `list_pages`, `get_page`, `create_page_draft`, `list_blog_posts`, `get_blog_post`, `create_blog_draft`, `suggest_seo_metadata`, `list_forms`, `get_form_submissions`.

> [!IMPORTANT]
> The password vault is never exposed to MCP. AI agents have no access to stored secrets.

➡️ Tool parameters, required scopes, editor config paths and the `stdio` setup: **[plugins/plugin-mcp/api/README.md](plugins/plugin-mcp/api/README.md)**

## Security

**Authentication & sessions**

- `bcrypt` password hashing with dummy-hash checks against user enumeration.
- `HttpOnly`, `SameSite` session cookies with `HS256`-signed JWTs.
- Per-device and revoke-all session management; suspending a user ends sessions and blocks access with `403`.
- The `/setup` wizard locks permanently after the first admin is created.

**Access control**

- Role-based permissions on every endpoint and scoped tokens (`pages:read`, `blog:write`, …) for agents.
- Double-submit CSRF protection on state-changing requests and Zod validation on all input.

**Secrets & infrastructure**

- Vault items are encrypted in the browser (AES-GCM, PBKDF2-SHA512 key with ≥ 600,000 iterations).
- API token secrets are encrypted at rest with AES-256-GCM under an Argon2id-derived key.
- Uploads are verified by magic bytes (PNG, JPEG, WebP); SVG and XML are rejected.
- Sensitive fields (`password`, `token`, `secret`) are redacted from logs; production containers run as non-root.

## Testing & Commands

Tests use Node's built-in `node:test` runner with no external mocking library:

- **In-memory tests** (`npm test`) — unit, service, CLI and Fastify `inject()` route tests on the shared in-memory DB and cache. No Docker needed.
- **Integration tests** (`npm run test:integration:once`) — real MongoDB 8 (`27019`) and Redis 8 (`6381`) in RAM-backed `tmpfs` containers, isolated from your dev database.
- **Contract parity** — the same contract suites run against in-memory and real adapters, so sorting, unique indexes, dates and cache TTLs behave identically.

```bash
npm test                       # in-memory tests
npm run test:integration:once  # start test containers, run integration tests, clean up
npm run ci                     # build, typecheck, lint and tests (ci:full adds integration)
npm run typecheck              # TypeScript check across all workspaces
npm run lint                   # ESLint across all workspaces
npm run logs / npm run down    # follow logs / stop the dev stack
npm run db:backup              # timestamped MongoDB backup in backups/
npm run db:restore             # restore with confirmation and a safety backup first
```

## Deployment

| Aspect     | Development (`Dockerfile.dev`)      | Production (`Dockerfile`)               |
| :--------- | :---------------------------------- | :-------------------------------------- |
| Image size | ~2.8 GB (dev dependencies, `tsx`)   | **~180 MB** standalone runtime          |
| Execution  | Bind-mounted source with hot reload | Compiled `dist/` and Next.js standalone |
| User       | Development user                    | Non-root (`USER node`)                  |

`npm run docker:build` builds the `cms-api` and `cms-admin` images; tagged releases are published to GHCR by the release workflow. On a server you don't need the repository — copy a project's `docker-compose.yml` and `.env`, then:

```bash
docker compose pull && docker compose up -d
```

## License

[MIT](LICENSE)
