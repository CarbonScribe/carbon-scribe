# CarbonScribe Corporate Platform Backend

![NestJS](https://img.shields.io/badge/NestJS-10.0-red)
![Prisma](https://img.shields.io/badge/Prisma-7.4-blue)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16+-green)
![TypeScript](https://img.shields.io/badge/TypeScript-5.0-blue)
![License](https://img.shields.io/badge/license-AGPL--3.0-green)

The **Corporate Platform Backend** is a NestJS service that powers the enterprise carbon credit retirement system for CarbonScribe. It provides instant retirement capabilities, compliance reporting, marketplace functionality, and blockchain integration for corporate carbon management.

This service is **Layer 4** of the CarbonScribe 7-layer architecture, enabling corporations to purchase, retire, and report carbon credits with full transparency and on-chain verification.

---

## 📋 Table of Contents
* [Overview](#-overview)
* [Architecture](#️-architecture)
* [Tech Stack](#tech-stack)
* [Prerequisites](#prerequisites)
* [Installation](#installation)
* [Configuration](#configuration)
* [Database Setup](#database-setup)
* [Running the Service](#running-the-service)
* [API Documentation](#api-documentation)
* [Testing](#testing)
* [Project Structure](#project-structure)
* [Contributing](#contributing)
* [Troubleshooting](#troubleshooting)
* [License](#license)

---

## 🌟 Overview
The Corporate Platform Backend handles all server-side operations for corporate carbon credit management:

* **Instant Credit Retirement:** One-click retirement with on-chain verification.
* **Certificate Generation:** PDF certificates with IPFS anchoring.
* **Compliance Reporting:** Automated ESG reports (GHG Protocol, CSRD, SBTi).
* **Marketplace Operations:** Dutch auctions, credit discovery, and portfolio management.
* **Blockchain Integration:** Stellar/Soroban smart contract interactions.
* **Real-time Analytics:** Impact dashboards and carbon accounting.

---

## 🏗️ Architecture
```
┌─────────────────────────────────────────────────────────────┐
│                   Corporate Platform Backend                 │
├─────────────────────────────────────────────────────────────┤
│                      Presentation Layer                       │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │   Controllers│  │   Webhooks  │  │   GraphQL Resolvers │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
├─────────────────────────────────────────────────────────────┤
│                       Service Layer                          │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │  Retirement │  │ Compliance  │  │    Marketplace      │  │
│  │   Service   │  │   Service   │  │      Service        │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │  Analytics  │  │ Certificate │  │    Validation       │  │
│  │   Service   │  │   Service   │  │      Service        │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
├─────────────────────────────────────────────────────────────┤
│                    Integration Layer                         │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │   Stellar   │  │    IPFS     │  │      Redis          │  │
│  │   Service   │  │   Service   │  │      Cache          │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
├─────────────────────────────────────────────────────────────┤
│                      Data Layer                              │
│  ┌───────────────────────────────────────────────────────┐  │
│  │              PostgreSQL + Prisma ORM                   │  │
│  │         Companies │ Credits │ Retirements │ Certs      │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```
---

## 💻 Tech Stack

| Component | Technology | Purpose |
| :--- | :--- | :--- |
| **Framework** | NestJS 10.x | Node.js server framework |
| **Language** | TypeScript 5.x | Type-safe JavaScript |
| **Database** | PostgreSQL 16+ | Primary data store |
| **ORM** | Prisma 7.4+ | Type-safe database access |
| **Cache** | Redis 7+ | Real-time data & sessions |
| **Blockchain** | Stellar SDK + Soroban | On-chain operations |
| **Storage** | IPFS (Pinata) | Certificate permanence |
| **PDF Generation** | PDFKit | Retirement certificates |
| **Validation** | class-validator + class-transformer | DTO validation |
| **Testing** | Jest + Supertest | Unit & E2E tests |
| **Documentation** | Swagger/OpenAPI | API documentation |

---

## 📋 Prerequisites

Before you begin, ensure you have installed:
* **Node.js**: 20.x or higher
* **npm**: 10.x or higher (or yarn/pnpm)
* **PostgreSQL**: 16.x or higher
* **Redis**: 7.x or higher (for caching)
* **Git**: for version control
* **Stellar Testnet Account**: (for development)

---

## 🔧 Installation

### 1. Clone the Repository
```bash
  # Clone your fork
  git clone https://github.com/YOUR_USERNAME/carbon-scribe.git
  cd corporate-platform/corporate-platform-backend
  npm install
  npm install -g prisma
  # or use npx
  npx prisma --version
  cp .env.example .env

  # Generate Prisma Client
  npx prisma generate

  # Run initial migration
  npx prisma migrate dev --name init
```

## Kafka Setup (Required For Event Bus)

This service uses Kafka for the event bus and topic bootstrap on startup.
If Kafka is not reachable from `KAFKA_BROKERS`, event-driven features (producer,
consumer, DLQ, topic management) will not work.

### Start Kafka Locally (Docker)

If you already have Zookeeper running on `localhost:2181`, start Kafka with:

```bash
docker run -d --name kafka \
  -p 9092:9092 \
  -e KAFKA_BROKER_ID=1 \
  -e KAFKA_ZOOKEEPER_CONNECT=host.docker.internal:2181 \
  -e KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://localhost:9092 \
  -e KAFKA_LISTENERS=PLAINTEXT://0.0.0.0:9092 \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 \
  confluentinc/cp-kafka:7.5.0
```

On Linux, if `host.docker.internal` is not available, use your host IP or run
Kafka and Zookeeper in the same Docker network.

### Verify Kafka Connectivity

```bash
nc -zv localhost 9092
```

On successful backend startup, you should see logs similar to:

- `Kafka connected successfully.`
- `Creating ... Kafka topics...`
- `Topics created successfully.`

## Environment Configuration

Copy `.env.example` to `.env` and set values for your local machine:

```bash
cp .env.example .env
```

Minimum properties contributors should set for reliable local startup:

```env
NODE_ENV=development
PORT=4000
API_PREFIX=api/v1

DATABASE_URL=postgresql://username:password@localhost:5432/db

MAX_BATCH_TRANSFERS=100

REDIS_HOST=127.0.0.1
REDIS_PORT=6379

KAFKA_BROKERS=localhost:9092
KAFKA_CLIENT_ID=corporate-platform-backend
KAFKA_SSL_ENABLED=false
KAFKA_RETRY_INITIAL=300
KAFKA_RETRY_MAX=5

JWT_SECRET=replace-with-a-strong-secret
JWT_EXPIRY=15m
```

`PORT=4000` is recommended locally to avoid conflicts with other services on `3000`.

## Development Seed Login

For local development, the backend can optionally seed a default development account.

Default seeded credentials:

- Email: `admin@acme.com`
- Password: `Demo123!`

Behavior:

- Runs only when `DEV_SEED_ENABLED=true` and `NODE_ENV` is `development` or `test`
- Creates or updates the default company and user idempotently
- Does not reset an existing seeded password unless `DEV_SEED_RESET_PASSWORD=true`
- Refuses non-local `DATABASE_URL` hosts unless `DEV_SEED_ALLOW_NON_LOCAL_DATABASE=true` is explicitly set

Seed configuration variables (in `.env`):

- `DEV_SEED_ENABLED`
- `DEV_SEED_EMAIL`
- `DEV_SEED_PASSWORD`
- `DEV_SEED_FIRST_NAME`
- `DEV_SEED_LAST_NAME`
- `DEV_SEED_ROLE`
- `DEV_SEED_COMPANY_ID`
- `DEV_SEED_COMPANY_NAME`
- `DEV_SEED_RESET_PASSWORD`
- `DEV_SEED_ALLOW_NON_LOCAL_DATABASE`

This is intended for local development only. Seeding must be explicitly enabled and is rejected outside `development`/`test`.

## Retirement Scheduling API

The backend supports both plural and singular scheduling route prefixes for compatibility:

- `POST /api/v1/retirement-schedules` and `POST /api/v1/retirement-scheduling`
- `GET /api/v1/retirement-schedules` and `GET /api/v1/retirement-scheduling`
- `GET /api/v1/retirement-schedules/:id` and `GET /api/v1/retirement-scheduling/:id`
- `PATCH /api/v1/retirement-schedules/:id`
- `PATCH /api/v1/retirement-scheduling/:id` and `PUT /api/v1/retirement-scheduling/:id`
- `DELETE /api/v1/retirement-schedules/:id` and `DELETE /api/v1/retirement-scheduling/:id`

`PUT` support on the singular route is provided for frontend clients that perform full-update semantics.

## Retirement Analytics API

Retirement analytics endpoints are exposed at `api/v1/retirement-analytics` and are scoped to the authenticated user's company:

- `GET /api/v1/retirement-analytics/purpose-breakdown`
- `GET /api/v1/retirement-analytics/trends`
- `GET /api/v1/retirement-analytics/forecast`
- `GET /api/v1/retirement-analytics/impact`
- `GET /api/v1/retirement-analytics/progress`
- `GET /api/v1/retirement-analytics/summary`

For API key integrations, equivalent endpoints are available under:

- `GET /api/v1/integrations/retirement-analytics/*`

## IPFS API

IPFS-backed document and certificate management endpoints are available at `api/v1/ipfs`:

- `POST /api/v1/ipfs/upload`
- `POST /api/v1/ipfs/batch/upload`
- `POST /api/v1/ipfs/batch/pin`
- `GET /api/v1/ipfs/:cid`
- `GET /api/v1/ipfs/:cid/metadata`
- `DELETE /api/v1/ipfs/:cid`
- `POST /api/v1/ipfs/certificate/:retirementId`
- `GET /api/v1/ipfs/certificate/:cid/verify`
- `GET /api/v1/ipfs/documents`
- `GET /api/v1/ipfs/documents/:referenceId`

## 🚦 Idempotency for Uploads

All file upload endpoints (`/api/v1/ipfs/upload`, `/api/v1/ipfs/batch/upload`) require an `idempotencyKey` parameter. This key must be unique per logical file upload attempt. If a request with the same `idempotencyKey` is retried (e.g., due to network issues), the backend will return the original upload record and never create duplicates.

- **Single Upload:**
  - Field: `idempotencyKey` (string, required)
  - Example (multipart/form-data):
    - `idempotencyKey: 123e4567-e89b-12d3-a456-426614174000`
    - `file: <yourfile.pdf>`
- **Batch Upload:**
  - Each file object must include an `idempotencyKey`.

If `idempotencyKey` is missing, the API returns an error. Duplicate requests with the same key return the same record and `cid`.

See [test/ipfs-idempotency.e2e-spec.ts](test/ipfs-idempotency.e2e-spec.ts) for usage examples.

## 🚀 Streaming Upload Support

All upload endpoints now support streaming large files efficiently:

- **Single Upload:**
  - Endpoint: `/api/v1/ipfs/upload`
  - Accepts a single file as multipart/form-data (field: `file`).
  - File is streamed from disk to IPFS/Pinata, minimizing memory usage.
  - Required field: `idempotencyKey` (string).

- **Batch Upload:**
  - Endpoint: `/api/v1/ipfs/batch/upload`
  - Accepts multiple files as multipart/form-data (field: `files`).
  - Each file must have a corresponding `idempotencyKey` (send as `idempotencyKeys[]` in the form body, order must match files array).
  - Each file is streamed from disk to IPFS/Pinata.

**Limitations:**
- Maximum file size per upload is 1GB by default (configurable).
- Antivirus scanning is not yet implemented for streams (see future roadmap).
- If an upload is interrupted, partial files are cleaned up from disk.

See code and tests for usage examples.

## 📁 Project Structure
```
corporate-platform-backend/
├── src/
│   ├── analytics/
│   ├── api-key/
│   ├── app.controller.spec.ts
│   ├── app.controller.ts
│   ├── app.module.ts
│   ├── app.service.ts
│   ├── auction/
│   ├── audit/
│   ├── audit-trail/
│   ├── auth/
│   ├── cache/
│   ├── cart/
│   ├── cbam/
│   ├── compliance/
│   ├── config/
│   ├── corsia/
│   ├── credit/
│   ├── csrd/
│   ├── event-bus/
│   ├── framework-registry/
│   ├── ghg-protocol/
│   ├── ipfs/
│   ├── logger/
│   ├── main.ts
│   ├── marketplace/
│   ├── multi-tenant/
│   ├── order/
│   ├── portfolio/
│   ├── rbac/
│   ├── retirement/
│   ├── retirement-analytics/
│   ├── retirement-scheduling/
│   ├── security/
│   ├── shared/
│   ├── shims.d.ts
│   ├── stellar/
│   ├── team-collaboration/
│   ├── team-management/
│   ├── types/
│   └── webhooks/
├── prisma/
│   ├── schema.prisma
│   └── migrations/
├── test/
│   ├── api-key-integration.e2e-spec.ts
│   ├── app.e2e-spec.ts
│   ├── compliance.e2e-spec.ts
│   ├── jest-e2e.json
│   ├── marketplace.e2e-spec.ts
│   ├── portfolio.e2e-spec.ts
│   ├── retirement.e2e-spec.ts
│   └── team-collaboration.e2e-spec.ts
├── .env.example
├── .eslintrc.js
├── .prettierrc
├── nest-cli.json
├── package.json
├── prisma.config.js
├── tsconfig.json

## Stellar Transfer API (Frontend Integration)

The backend exposes transfer endpoints used by the corporate web client:

- `POST /api/v1/stellar/transfers`
- `POST /api/v1/stellar/transfers/batch`
- `GET /api/v1/stellar/purchases/:id/transfer-status`

Compatibility note:

- `GET /api/v1/purchases/:id/transfer-status` remains available for legacy clients.

Single transfer request body:

- `purchaseId`: string
- `companyId`: string
- `projectId`: string
- `amount`: number (minimum `1`)
- `contractId`: string
- `fromAddress`: string
- `toAddress`: string

Batch request body:

- `transfers`: `InitiateTransferDto[]`

Transfer status response fields can include:

- `id`
- `purchaseId`
- `companyId`
- `projectId`
- `amount`
- `status` (`PENDING`, `CONFIRMED`, `FAILED`)
- `transactionHash`
- `errorMessage`
- `confirmedAt`
└── README.md
```
---
CarbonScribe Corporate Platform Backend - Making corporate carbon retirement instant, transparent, and verifiable. 🌍

## API Key Authentication

The backend includes an API key management module at `src/api-key/` for machine-to-machine access.

Management endpoints (JWT admin required):

- `POST /api/v1/api-keys` - Create a key (returns the secret once)
- `GET /api/v1/api-keys` - List company API keys
- `GET /api/v1/api-keys/:id` - Get API key details (no secret)
- `PATCH /api/v1/api-keys/:id` - Update name/permissions/limits/expiry
- `DELETE /api/v1/api-keys/:id` - Revoke a key
- `POST /api/v1/api-keys/:id/rotate` - Rotate and return a new secret once
- `GET /api/v1/api-keys/:id/usage` - Usage summary (request count, last used)

For API key protected endpoints, send the key in either:

- `x-api-key: sk_live_...`
- `Authorization: Bearer sk_live_...`

The `ApiKeyGuard` enforces key validity, expiry, optional IP whitelist, permissions metadata, and per-key rate limiting headers (`X-RateLimit-*`).

Designated API key protected endpoints for programmatic reporting:

- `GET /api/v1/integrations/retirement-analytics/purpose-breakdown`
- `GET /api/v1/integrations/retirement-analytics/trends`
- `GET /api/v1/integrations/retirement-analytics/forecast`
- `GET /api/v1/integrations/retirement-analytics/impact`
- `GET /api/v1/integrations/retirement-analytics/progress`
- `GET /api/v1/integrations/retirement-analytics/summary`

These endpoints require the API key permission `analytics:read` and automatically scope analytics queries to the key's `companyId`.

## Team Management Core Service

The backend now includes a dedicated Team Management module at `src/team-management/` with multi-tenant RBAC-aware operations for members, roles, permissions, and invitations.

Core endpoints:

- `GET /api/v1/team/members`
- `GET /api/v1/team/members/:id`
- `POST /api/v1/team/members`
- `PUT /api/v1/team/members/:id`
- `DELETE /api/v1/team/members/:id`
- `POST /api/v1/team/members/:id/reactivate`
- `POST /api/v1/team/members/:id/role`
- `GET /api/v1/team/roles`
- `POST /api/v1/team/roles`
- `PUT /api/v1/team/roles/:id`
- `DELETE /api/v1/team/roles/:id`
- `GET /api/v1/team/permissions`
- `GET /api/v1/team/permissions/my`
- `POST /api/v1/team/invitations`
- `GET /api/v1/team/invitations`
- `POST /api/v1/team/invitations/:token/accept`
- `POST /api/v1/team/invitations/:id/resend`
- `DELETE /api/v1/team/invitations/:id`

Implementation notes:

- Invitation tokens expire after 7 days.
- System roles (`ADMIN`, `MANAGER`, `ANALYST`, `VIEWER`) are provisioned per company automatically.
- Audit trail events are recorded in `AuditLog` for member, role, and invitation changes.
- Permission checks are integrated with the existing `JwtAuthGuard` + `PermissionsGuard` flow through `RbacService`.

## Credit Module: Database Migration

The project includes a new `Credit` and extended `Project` models in `prisma/schema.prisma` used by the `src/credit` module.

After pulling these changes, run the Prisma migration and generator to update your database and client:

```bash
# generate client
npx prisma generate

# create and apply migration (interactive)
npx prisma migrate dev --name add_credit_models
```

If you manage migrations centrally, prefer creating the migration in your CI or local environment and reviewing it before applying in production.

## Audit Trail Service Module

The backend now includes an immutable audit trail module at `src/audit-trail/` for compliance-relevant activity tracking with tamper-evident hash chaining and optional Stellar anchoring.

Core endpoints:

- `GET /api/v1/audit-trail/events`
- `GET /api/v1/audit-trail/events/:id`
- `GET /api/v1/audit-trail/entity/:entityType/:entityId`
- `GET /api/v1/audit-trail/verify/:id`
- `POST /api/v1/audit-trail/verify/batch`
- `GET /api/v1/audit-trail/chain/integrity`
- `POST /api/v1/audit-trail/anchor`
- `GET /api/v1/audit-trail/export`
- `POST /api/v1/audit/anchor-hash` - Anchor an audit hash to a retirement record
- `GET /api/v1/audit/verify-hash/:tokenId` - Verify the audit hash for a given retirement record

Optional manual creation endpoint (JWT scoped):

- `POST /api/v1/audit-trail/events`

Query filters for `GET /events` and `GET /export`:

- `userId`, `eventType`, `action`, `entityType`, `entityId`, `from`, `to`, `page`, `limit`
- Export format via `format=csv|json` (default: `csv`)

Environment variables:

- `AUDIT_TRAIL_RETENTION_DAYS` (default `3650`)
- `AUDIT_STELLAR_ANCHOR_ENABLED` (`true|false`, default `false`)

Decorator usage summary:

- Use `@AuditLog({...})` on service methods.
- Provide `entityType` and `entityId` mapping from args/result.
- Expose `auditTrailService` on the class and ensure user context (`companyId`, `sub`/`userId`) is accessible via class state or method args.


## SBTi Service API (Science Based Targets initiative)

The backend provides a full SBTi (Science Based Targets initiative) service module for managing, validating, and tracking corporate climate targets in line with SBTi v5.0 criteria.

### Base Path
`/api/v1/sbti`

### Endpoints

#### Create SBTi Target
- **POST** `/api/v1/sbti/targets`
  - **Body:** `CreateTargetDto` (targetType, baseYear, targetYear, reductionPercent, companyId, etc.)
  - **Returns:** Created target object

#### List Company Targets
- **GET** `/api/v1/sbti/targets?companyId=...`
  - **Query:** `companyId` (string, required)
  - **Returns:** Array of SBTi targets for the company

#### Get Target Progress
- **GET** `/api/v1/sbti/targets/:id/progress`
  - **Params:** `id` (UUID, required)
  - **Returns:** Progress breakdown for the target (current emissions, reduction achieved, % complete)

#### Validate Target (SBTi v5.0)
- **POST** `/api/v1/sbti/targets/:id/validate`
  - **Params:** `id` (UUID, required)
  - **Returns:** Validation result (criteria met, errors, recommendations)

#### SBTi Progress Dashboard
- **GET** `/api/v1/sbti/dashboard?companyId=...`
  - **Query:** `companyId` (string, required)
  - **Returns:** Company-wide SBTi dashboard (targets, progress, gaps)

#### Calculate Retirement Gap
- **GET** `/api/v1/sbti/retirement-gap?companyId=...`
  - **Query:** `companyId` (string, required)
  - **Returns:** Amount of additional retirements needed to meet SBTi targets

### Authentication
All endpoints require JWT authentication. Some may require company admin or compliance roles.

### Example: Create Target
```json
POST /api/v1/sbti/targets
{
  "companyId": "uuid",
  "targetType": "ABSOLUTE",
  "baseYear": 2020,
  "targetYear": 2030,
  "reductionPercent": 42
}
```

### Example: Validate Target
```json
POST /api/v1/sbti/targets/uuid/validate
Response:
{
  "isValid": true,
  "criteria": ["Scope 1+2 reduction >= 42% by 2030"],
  "errors": []
}
```

---

## GHG Protocol Service Module

The backend now includes a dedicated GHG Protocol module at `src/ghg-protocol/` for Scope 1, 2, and 3 accounting backed by Prisma models, seeded emission factors, and audit-trail events.

Core endpoints:

- `POST /api/v1/ghg/emissions/record`
- `GET /api/v1/ghg/emissions/sources`
- `POST /api/v1/ghg/emissions/sources`
- `GET /api/v1/ghg/emissions/inventory`
- `GET /api/v1/ghg/emissions/inventory/year/:year`
- `GET /api/v1/ghg/emissions/trends`
- `GET /api/v1/ghg/factors`
- `POST /api/v1/ghg/calculate`

Implementation notes:

- Scope 1 uses direct activity × factor calculation for owned or controlled sources.
- Scope 2 supports both `LOCATION_BASED` and `MARKET_BASED` methodologies.
- Scope 3 supports category-based calculations for value-chain sources such as travel and purchased goods.
- Emission factors are seeded from EPA/DEFRA examples in `prisma/seed.ts` and cached in the service layer for repeated lookups.
- Annual inventory responses include verified vs unverified totals and framework-requirement coverage based on the `GHG` framework record.
- Every source creation, dry-run calculation, and persisted emission record creates an immutable audit event through `AuditTrailService`.

Database setup after pulling the change:

```bash
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
```

---

## 🛡️ Antivirus & Content Scanning

All uploaded files are scanned for malware using ClamAV before being persisted or pinned to IPFS.

- **Clean files** are accepted and processed as normal.
- **Infected or suspicious files** are rejected, not stored, and a clear error is returned to the user.
- All scan results are logged for audit and monitoring.
- If ClamAV is unavailable or a scan fails, the upload is rejected and an error is returned.

**Operational Guidance:**
- Ensure ClamAV is running and accessible (default: TCP 127.0.0.1:3310).
- Regularly update virus definitions (e.g., via `freshclam`).
- Monitor logs for scan failures or suspicious activity.

See [test/ipfs-antivirus.e2e-spec.ts](test/ipfs-antivirus.e2e-spec.ts) for test scenarios.

## 🔐 File Hash Verification

Uploaded files are hashed with SHA-256 during upload, and the digest is persisted with each IPFS document record.

- On upload:
  - The backend computes `contentHash` (SHA-256) from the uploaded file bytes.
  - The hash is stored on the `IpfsDocument` row.
- On retrieval/verification:
  - The backend recomputes SHA-256 from retrieved content.
  - The recomputed hash is compared to the persisted `contentHash`.
  - If they differ, the request is flagged with `integrity-check-failed` and logged as an integrity error.

This provides cryptographic integrity checks for evidence and certificate payloads across storage/retrieval flows.

## 🏛️ Retirement History Compliance API

The backend exposes robust endpoints for querying on-chain retirement history from the Retirement Tracker contract, supporting compliance reporting for GHG Protocol, CSRD, CORSIA, and other frameworks.

### Endpoints

- `GET /api/v1/compliance/retirements` — Query retirements with filters (entity, date range, framework, asset type, project, etc.)
- `GET /api/v1/compliance/retirements/:tokenId` — Fetch retirement record for a token (compliance view)
- `GET /api/v1/compliance/retirements/entity/:address` — List all retirements for an entity (compliance view)

#### Query Parameters
- `entity` — Entity address or ID
- `tokenId` — Retirement token or transaction hash
- `dateFrom`, `dateTo` — ISO date range
- `framework` — Compliance framework (GHG, CSRD, CORSIA, etc.)
- `assetType` — Asset type (e.g., CARBON)
- `project` — Project identifier

#### Example Request
```http
GET /api/v1/compliance/retirements?entity=GABC123&framework=GHG&dateFrom=2025-01-01&dateTo=2025-12-31
Authorization: Bearer <JWT>
```

#### Example Response
```json
[
  {
    "retiredAt": "2025-03-15T12:00:00Z",
    "entity": "GABC123",
    "assetType": "CARBON",
    "project": "ProjectX",
    "amount": 100,
    "framework": "GHG Protocol"
  }
]
```

#### Security & Audit
- All endpoints require JWT authentication and `compliance:view` permission.
- All queries are logged for audit trail and regulatory review.

#### Integration
- Data is normalized and mapped to compliance schemas for GHG, CSRD, CORSIA, etc.
- Results are suitable for automated, auditable compliance reporting.

#### Testing
- See `test/retirement-history.e2e-spec.ts` for integration tests and usage examples.
# Webhook security

Inbound `/api/v1/webhooks/stellar` and `/api/v1/webhooks/soroban` deliveries
must include `X-Webhook-Timestamp` and an HMAC-SHA256
`X-Webhook-Signature` over `${timestamp}.${raw_request_body}`. Timestamps older
than five minutes, invalid signatures, and excessive requests are rejected and
recorded as security events. Configure `WEBHOOK_SIGNING_SECRET`; it is
separate from JWT and Stellar credentials.
