# myfirstdb-lakebase-app

A knowledge-base note-taking app on Databricks Apps, built with [AppKit](https://developers.databricks.com/docs/appkit/v0/), React, TypeScript, and Tailwind CSS.

**Features:**
- **Notes** in Markdown with edit and preview modes, in a single shared knowledge base
- **Time tracking** per note: start/stop timer plus manual entries. The total (finished entries plus the running timer, counting up live) is shown in the note header and on every list row.
- **Completing notes**: Complete stops the note's timer and moves it to the **Archive** view, which shows the completion date and total time. Archived notes can be reopened or deleted, and the assistant still searches them and marks completed sources.
- **Prioritization**: Low, Medium, High, Urgent
- **Tagging**: free-form tags, filterable (notes must have all selected tags)
- **Interconnected notes**: `[[Note Title]]` or `[[Note Title|label]]` wiki-links with a backlinks panel. Renaming a note rewrites links to it in other notes.
- **Assistant**: read-only Q&A over your notes with citations, using RAG over pgvector embeddings in Lakebase

**Enabled plugins:**
- **Lakebase** -- Fully managed Postgres database for transactional (OLTP) workloads on Databricks
- **Server** -- Express HTTP server with static file serving and Vite dev mode

**Data and models:**
- All tables live in the Postgres schema `kb`, created at startup (`server/routes/lakebase/schema.ts`). It requires the `vector` extension.
- Notes are split into chunks of about 800 tokens with 100 overlap. Each chunk is prefixed with the note title and embedded with `databricks-gte-large-en` (1024 dims) on every save. If embedding fails, the save is rolled back.
- The assistant retrieves the 6 most similar chunks and answers with `databricks-meta-llama-3-3-70b-instruct`.
- With every question, the assistant also gets each note's tags, priority, status and tracked time (including running timers and archived notes), and totals per status, priority and tag. All of these are computed in SQL (`server/routes/lakebase/metadata.ts`), so the model quotes totals instead of adding times. Tag, priority, completion and time changes don't re-embed notes.

## Prerequisites

- Node.js v22+ and npm
- Databricks CLI (for deployment)
- Access to a Databricks workspace

## Databricks Authentication

### Local Development

For local development, configure your environment variables by creating a `.env` file:

```bash
cp .env.example .env
```

Edit `.env` and set the environment variables you need:

```env
DATABRICKS_HOST=https://your-workspace.cloud.databricks.com
DATABRICKS_APP_PORT=8000
# ... other environment variables, depending on the plugins you use
```

#### Lakebase Configuration

The Lakebase plugin requires additional environment variables for PostgreSQL connectivity. To learn how to configure the Lakebase plugin, see the [Lakebase plugin documentation](https://developers.databricks.com/docs/appkit/v0/plugins/lakebase).

#### Model Serving Configuration

The app calls two Model Serving endpoints. Set their names in `.env` for local development. When deployed, `app.yaml` injects them from the `embedding-endpoint` and `chat-endpoint` app resources in `databricks.yml`.

```env
EMBEDDING_ENDPOINT=databricks-gte-large-en
CHAT_ENDPOINT=databricks-meta-llama-3-3-70b-instruct
```

Locally, the endpoints are called with your CLI profile (`DATABRICKS_CONFIG_PROFILE`). When deployed, they are called as the app's service principal.

### CLI Authentication

The Databricks CLI requires authentication to deploy and manage apps. Configure authentication using one of these methods:

#### OAuth U2M

Interactive browser-based authentication with short-lived tokens:

```bash
databricks auth login --host https://your-workspace.cloud.databricks.com
```

This will open your browser to complete authentication. The CLI saves credentials to `~/.databrickscfg`.

#### Configuration Profiles

Use multiple profiles for different workspaces:

```ini
[DEFAULT]
host = https://dev-workspace.cloud.databricks.com

[production]
host = https://prod-workspace.cloud.databricks.com
client_id = prod-client-id
client_secret = prod-client-secret
```

Deploy using a specific profile:

```bash
databricks bundle deploy --profile production
```

**Note:** Personal Access Tokens (PATs) are legacy authentication. OAuth is strongly recommended for better security.

## Getting Started

### Install Dependencies

```bash
npm install
```

### Development

Run the app in development mode with hot reload:

```bash
npm run dev
```

The app will be available at the URL shown in the console output.

### Build

Build both client and server for production:

```bash
npm run build
```

This creates:

- `dist/server.js` - Compiled server bundle
- `client/dist/` - Bundled client assets

### Production

Run the production build:

```bash
npm start
```

## Tests

```bash
npm test                      # unit tests
KB_DB_TESTS=1 npm test        # also runs the metadata SQL tests against Lakebase (temp tables, rolled back)
```

The database tests use the connection settings in `.env` and your Databricks CLI login.

## Code Quality

There are a few commands to help you with code quality:

```bash
# Type checking
npm run typecheck

# Linting
npm run lint
npm run lint:fix

# Formatting
npm run format
npm run format:fix
```

## Deployment with Databricks Asset Bundles

### 1. Configure Bundle

Update `databricks.yml` with your workspace settings:

```yaml
targets:
  default:
    workspace:
      host: https://your-workspace.cloud.databricks.com
```

Make sure to replace all placeholder values in `databricks.yml` with your actual resource IDs.

### 2. Enable pgvector

The `vector` extension must exist in the Lakebase database. Run this once as a role with sufficient privileges:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

### 3. Run database migrations

The app's service principal doesn't own `kb`, so it can't alter tables. Before deploying a version that needs a new migration, run the scripts in [`scripts/migrations/`](scripts/migrations/) in order, as the owner of `kb`. They're safe to run more than once and keep existing data. Starting the app locally as the owner also applies them.

```bash
psql "<connection string>" -f scripts/migrations/001_notes_completed_at.sql
```

If a migration is missing, the deployed app logs `[kb] Column kb.notes.completed_at is missing`.

### 4. Deploy

Deploy and start the app with a single command:

```bash
databricks apps deploy
```

`databricks apps deploy` validates the project, deploys it, starts the app, and prints its URL.

### 5. Grant the app's service principal access to `kb`

The `kb` schema is created by whichever role starts the app first. If that was your user during local development, the app's service principal can't read it until you grant access. Run [`scripts/grant-app-sp.sql`](scripts/grant-app-sp.sql) as the schema owner, as described in the script's header. Re-run it if new tables are added by a role other than the service principal.

Symptoms of missing grants: API calls return 500, and the app logs show `permission denied for schema kb`.

### 6. Smoke test

Create a note, link it to another note with `[[Title]]`, rename it, and ask the assistant a question.

### Deploy to Production

1. Configure the production target in `databricks.yml`
2. Deploy to production:

```bash
databricks apps deploy -t prod
```

> **Restarting a stopped app:** apps stop after a period of inactivity. To start one again without redeploying, run `databricks apps start <APP_NAME>`.

## Project Structure

```
* client/          # React frontend
  * src/           # Source code
  * public/        # Static assets
* server/          # Express backend
  * server.ts      # Server entry point
  * routes/lakebase/  # Knowledge-base API, schema, RAG and model client
* scripts/         # grant-app-sp.sql (service principal grants for schema kb), migrations/
* shared/          # Shared types
* databricks.yml   # Bundle configuration
* app.yaml         # App configuration
* .env.example     # Environment variables example
```

## Tech Stack

- **Backend**: Node.js, Express
- **Frontend**: React.js, TypeScript, Vite, Tailwind CSS, React Router
- **UI Components**: Radix UI, shadcn/ui
- **Databricks**: AppKit SDK
