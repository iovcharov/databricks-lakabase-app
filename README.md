# Knowledge Base

A note-taking app with time tracking and a retrieval-augmented (RAG) assistant, built on **Databricks Apps**, **Lakebase Postgres** with `pgvector`, and **Model Serving**.

It started as the Lakebase todo starter template and was extended for the Databricks AppQuest challenge with the help of an AI coding agent. The design notes are in [`PLAN.md`](PLAN.md).

## Features

- **Markdown notes** with edit and preview modes, search, and sorting
- **Tags** (free-form, filterable) and **priorities** (`low`, `medium`, `high`, `urgent`)
- **Wiki links**: `[[Note Title]]` or `[[Note Title|label]]`, with backlinks. Renaming a note updates the links to it.
- **Time tracking**: a start/stop timer and manual entries, with a total per note
- **Archive**: completing a note stops its timer and moves it out of the active list. It can be reopened.
- **Assistant**: read-only Q&A over your notes, with citations. It also answers questions about time, tags, priority and status.

> All notes form one shared knowledge base. Anyone with access to the app can read, edit and delete them.

## Architecture

```mermaid
flowchart LR
  UI[React client] -->|REST /api| API[Node.js server<br/>AppKit + Express]
  API -->|SQL| DB[(Lakebase Postgres<br/>schema kb, pgvector)]
  API -->|embeddings| EMB[databricks-gte-large-en]
  API -->|chat| LLM[databricks-meta-llama-3-3-70b-instruct]
```

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite, Tailwind CSS, React Router |
| Backend | Node.js, TypeScript, Express (through Databricks AppKit), Zod |
| Database | Lakebase Postgres, `pgvector` with an HNSW cosine index |
| AI | Databricks Model Serving |
| Deployment | Databricks Apps, Declarative Automation Bundles (`databricks.yml`) |

## How it works

### Saving a note

Creating a note, or changing its title or content, runs in one database transaction:

1. Save the note and its tags.
2. Parse `[[links]]` into `kb.note_links`.
3. Split the content into chunks of about 800 tokens with a 100-token overlap (estimated as 4 characters per token). Each chunk starts with the note title.
4. Embed the chunks (1024 dimensions) and store them in `kb.note_chunks`.

If embedding fails, the whole save is rolled back, so notes and vectors stay consistent. Deleting a note also deletes its chunks. Changing only tags, priority, status or time does not re-embed.

### Asking the assistant

1. The question is embedded, and the 6 closest chunks are selected by cosine distance.
2. In parallel, SQL collects each note's status, priority, tags and tracked time, plus totals. Archived notes are included.
3. The model receives the instructions, the last 10 chat messages, the chunks, the metadata and the question.
4. The `[n]` citations in the answer are mapped back to notes.

Time totals are calculated in SQL, not by the model, which is instructed to quote them exactly.

## Data model

```mermaid
erDiagram
  notes ||--o{ note_tags : has
  tags ||--o{ note_tags : labels
  notes ||--o{ note_links : "links from"
  notes |o--o{ note_links : "links to"
  notes ||--o{ time_entries : tracks
  notes ||--o{ note_chunks : "is embedded as"
```

All tables are in the `kb` schema, defined in [`schema.ts`](server/routes/lakebase/schema.ts). The app creates them at startup if `kb` does not exist yet, or if the connecting role owns it.

## Project structure

```
client/src/
  pages/            Notes list and archive, note editor, assistant
  components/       Markdown view, tag input, timer
  lib/api.ts        All calls to the server
server/
  server.ts         Entry point
  routes/lakebase/
    kb-routes.ts          API routes and input validation
    notes-service.ts      Notes, tags, links, embedding on save
    time-service.ts       Timer and time entries
    assistant-service.ts  Retrieval, prompt and citations
    metadata.ts           SQL totals for the assistant
    models.ts             Model Serving client
    chunking.ts, wikilinks.ts
    schema.ts             Database schema
scripts/            Database grants and migrations
databricks.yml      App, database and endpoint resources
app.yaml            Start command and environment variables
```

## Setup

### Prerequisites

- Node.js **22.12 or newer** and npm
- A recent [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/)
- A Databricks workspace with Apps, Lakebase and Model Serving

On Windows with WSL, install Node.js and the CLI **inside** the Linux distribution.

### 1. Clone and install

```bash
git clone https://github.com/iovcharov/databricks-lakabase-app.git
cd databricks-lakabase-app
npm install
```

### 2. Log in to your workspace

```bash
databricks auth login --host https://<your-workspace-url> --profile <profile>
export DATABRICKS_CONFIG_PROFILE=<profile>
```

### 3. Prepare Lakebase

Create a Lakebase Postgres project in your workspace. Then open its SQL editor, select the `production` branch and the `databricks_postgres` database, and run:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

### 4. Point the bundle at your resources

Get your database resource name (the `name` field):

```bash
databricks postgres list-databases projects/<project-id>/branches/production -o json
```

In `databricks.yml`, replace these values with your own:

```yaml
targets:
  default:
    workspace:
      host: https://<your-workspace-url>
    variables:
      postgres_branch: projects/<project-id>/branches/production
      postgres_database: <database resource name>
```

The model endpoints are set by the `embedding_endpoint` and `chat_endpoint` variables in the same file. Check under **Serving** that they exist in your workspace. A replacement embedding model must return 1024-dimensional vectors.

### 5. Deploy

```bash
databricks apps deploy
databricks apps get myfirstdb-lakebase-app   # shows the app URL
```

On first start, the app's service principal creates the `kb` schema and owns it.

> **Deploy before running locally.** If a local run creates `kb` first, your user owns it, and the deployed app needs extra grants (see [Troubleshooting](#troubleshooting)).

### 6. Run locally (optional)

```bash
cp .env.example .env
databricks postgres list-endpoints projects/<project-id>/branches/production -o json
```

Set these values in `.env`:

| Variable | Value |
|---|---|
| `DATABRICKS_CONFIG_PROFILE` | Your CLI profile (add this line) |
| `DATABRICKS_HOST` | Your workspace URL |
| `LAKEBASE_ENDPOINT` | The endpoint's `name` |
| `PGHOST` | The endpoint's `status.hosts.host` |
| `PGDATABASE` | `databricks_postgres` |
| `PGPORT`, `PGSSLMODE` | `5432`, `require` |
| `EMBEDDING_ENDPOINT`, `CHAT_ENDPOINT` | The serving endpoint names |
| `DATABRICKS_APP_PORT` | `8000` |

```bash
npm run dev
```

Open the URL shown in the terminal. Your user needs access to the data; the Lakebase project owner has it by default.

## API

| Method and path | Purpose |
|---|---|
| `GET /api/notes` | List notes. Query: `q`, `tags` (comma-separated), `priority`, `sort`, `status` |
| `POST /api/notes` | Create a note |
| `GET`, `PATCH`, `DELETE /api/notes/:id` | Read, update or delete a note |
| `GET /api/notes/by-title/:title` | Find a note ID by title |
| `POST /api/notes/:id/complete`, `/reopen` | Archive or restore a note |
| `GET /api/tags` | Tags with counts. Query: `status` |
| `GET`, `POST /api/notes/:id/time` | List or add time entries |
| `POST /api/notes/:id/time/start`, `/stop` | Control the timer |
| `PATCH`, `DELETE /api/time/:entryId` | Edit or delete a time entry |
| `POST /api/assistant/ask` | Ask a question. Body: `question`, `history` |

## Development

```bash
npm run typecheck
npm test            # tests that need no database
npm run build       # production build
```

To also test the metadata SQL against your Lakebase database, using temporary tables that are rolled back:

```bash
KB_DB_TESTS=1 npm test
```

## Troubleshooting

**"List notes failed" or `permission denied for schema kb` in the logs.** Your user owns the schema. Run [`scripts/grant-app-sp.sql`](scripts/grant-app-sp.sql) as that user; the script's header explains how. The service principal ID is `service_principal_client_id` in `databricks apps get`.

**Log says `kb.notes.completed_at is missing`.** If your user owns `kb`, run [`001_notes_completed_at.sql`](scripts/migrations/001_notes_completed_at.sql) as that user. The message can also appear before the grants above are applied.

**`'appkit' is not recognized` or `UNC paths are not supported` in WSL.** The Windows version of npm is being used. Install Node.js inside WSL and check with `which node npm`.

**"Model endpoint ... is unavailable".** Check the endpoint names under **Serving**, then read `databricks apps logs myfirstdb-lakebase-app`.

**The app is stopped.** Run `databricks apps start myfirstdb-lakebase-app`.

## Known limitations

- No per-user data or permissions inside the app
- Every question sends metadata for all notes, which suits a small knowledge base only
- The 6 closest chunks are always used, with no relevance threshold
- Embedding happens during save, so saving depends on the model's response time
- Chat history is not stored
