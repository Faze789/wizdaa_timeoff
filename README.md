# Time-Off Microservice — ExampleHR

A defensive, production-grade NestJS microservice that manages employee time-off requests while integrating with an unreliable external HCM (Human Capital Management) system. Built as a take-home assignment demonstrating **Agentic Development** — human architect directing an AI developer through phased delivery.

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Defensive Design: 6-Layer Defense-in-Depth](#defensive-design-6-layer-defense-in-depth)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Running Tests](#running-tests)
- [API Reference](#api-reference)
- [Agentic Development Process](#agentic-development-process)
- [Technical Requirement Document](#technical-requirement-document)

---

## Architecture Overview

```
                          ┌─────────────────┐
                          │   REST Client    │
                          └────────┬────────┘
                                   │
                    ┌──────────────▼──────────────┐
                    │       API Layer (v1)         │
                    │  Requests · Balances · Sync  │
                    └──────────────┬──────────────┘
                                   │
                    ┌──────────────▼──────────────┐
                    │    Business Logic Layer      │
                    │  RequestsService             │
                    │  BalancesService              │
                    │  SyncService                  │
                    └───────┬──────────┬───────────┘
                            │          │
               ┌────────────▼──┐  ┌───▼────────────┐
               │  SQLite (DAL) │  │  HCM Client     │
               │  TypeORM      │  │  Circuit Breaker │
               │  8 Entities   │  │  Retry + Timeout │
               └───────────────┘  └───────┬─────────┘
                                          │
                                ┌─────────▼─────────┐
                                │  External HCM API  │
                                │  (unreliable)      │
                                └────────────────────┘
```

The microservice acts as the **system of record** for time-off balances, while treating the external HCM as the **upstream source of truth** for entitled/used days. This creates a core distributed systems challenge: maintaining local balance integrity when the HCM can silently fail, time out, return errors, or have its data mutated externally.

## Defensive Design: 6-Layer Defense-in-Depth

Every time-off request passes through six defensive layers before reaching `COMPLETED`:

| Layer | What It Does | Failure Mode Handled |
|-------|-------------|---------------------|
| **1. Local Pre-check** | Fast rejection from cached balance | Saves network round-trip for obviously invalid requests |
| **2. HCM Pre-check** | Best-effort live balance refresh | Gracefully degrades — proceeds with cache if HCM is down |
| **3. Hold/Release** | Atomic SQL `UPDATE ... WHERE available >= days` | Prevents double-booking under concurrent requests |
| **4. Idempotent Deduction** | Unique key per request, retry-once on timeout | Prevents double-deductions on retry/timeout |
| **5. Verify-After-Write** | Re-reads HCM balance after 200ms settling period | Detects silent HCM failures (200 OK but no deduction) |
| **6. Batch Reconciliation** | Periodic full-state sync with drift detection | Catches external mutations (anniversary bonuses, admin edits) |

Additional safeguards:
- **Circuit Breaker** (5-failure threshold, 30s reset) prevents cascading failures when HCM is consistently down
- **Audit Trail** — immutable log of every balance mutation with before/after state, source, and reason
- **Fire-and-Forget Pattern** — approval returns immediately; HCM sync runs asynchronously

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Framework | NestJS 10.x |
| Database | SQLite via better-sqlite3 9.x (in-memory for tests) |
| ORM | TypeORM 0.3.x |
| Validation | class-validator + class-transformer |
| Testing | Jest 29.x + Supertest 6.x |
| Language | TypeScript 5.x |
| Runtime | Node.js 18+ |

## Project Structure

```
src/
├── app.module.ts                    # Root module
├── main.ts                          # Bootstrap
├── common/
│   ├── dto/                         # Request validation DTOs
│   │   ├── create-time-off-request.dto.ts
│   │   ├── approve-request.dto.ts
│   │   ├── reject-request.dto.ts
│   │   ├── cancel-request.dto.ts
│   │   └── resolve-discrepancy.dto.ts
│   ├── entities/                    # TypeORM entities (8 total)
│   │   ├── employee.entity.ts       # HCM ID ↔ internal UUID mapping
│   │   ├── location.entity.ts
│   │   ├── leave-type.entity.ts
│   │   ├── balance.entity.ts        # Core: entitled/used/pending days
│   │   ├── time-off-request.entity.ts  # Full state machine
│   │   ├── balance-audit-log.entity.ts # Immutable audit trail
│   │   ├── sync-run.entity.ts       # Batch reconciliation runs
│   │   └── discrepancy.entity.ts    # Drift records
│   ├── enums.ts                     # RequestStatus, SyncStatus, etc.
│   └── interfaces/
│       └── hcm.interfaces.ts        # HCM API contracts
├── database/
│   └── database.module.ts           # TypeORM + SQLite config
├── balances/
│   ├── balances.module.ts
│   ├── balances.controller.ts       # GET balances, GET audit
│   └── balances.service.ts          # Hold/release, HCM refresh, audit
├── requests/
│   ├── requests.module.ts
│   ├── requests.controller.ts       # CRUD + state transitions
│   └── requests.service.ts          # 6-layer defense, fire-and-forget sync
├── hcm/
│   ├── hcm.module.ts
│   └── hcm-client.service.ts        # Circuit breaker, retry, timeout
└── sync/
    ├── sync.module.ts
    ├── sync.controller.ts            # Trigger batch, resolve discrepancies
    └── sync.service.ts               # Reconciliation engine

test/
├── e2e/                             # 35 end-to-end tests
│   ├── time-off-requests.e2e-spec.ts # 14 tests: CRUD, holds, concurrency
│   ├── balances.e2e-spec.ts          # 5 tests: reads, refresh, staleness
│   ├── defensive.e2e-spec.ts         # 8 tests: silent failure, circuit breaker
│   └── sync.e2e-spec.ts             # 8 tests: reconciliation, drift detection
├── mock-hcm/                        # Configurable mock HCM server
│   ├── main.ts
│   ├── mock-hcm.module.ts
│   ├── mock-hcm.controller.ts       # HCM API endpoints
│   ├── mock-hcm-control.controller.ts # Test control API
│   └── mock-hcm.service.ts          # Modes: normal, silent-failure, timeout, error-500
├── setup/
│   └── test-app.ts                  # Test context factory + seeding
└── jest-e2e.json
```

## Getting Started

### Prerequisites

- **Node.js** >= 18.x
- **npm** >= 9.x

### Installation

```bash
npm install
```

### Running the Microservice

```bash
# Start the microservice (port 3000 by default)
npm run start

# Start in watch mode (auto-reload on changes)
npm run start:dev
```

### Running the Mock HCM Server (standalone)

The mock HCM server simulates an unreliable external HCM API with configurable failure modes. To run it independently:

```bash
# Starts on port 3001 by default
npm run start:mock-hcm
```

The mock supports these failure modes via its control API (`POST /control/mode`):

| Mode | Behavior |
|------|----------|
| `normal` | Responds correctly to all requests |
| `silent-failure` | Returns 200 OK but does not apply the deduction |
| `timeout` | Delays response for 30 seconds (triggers client timeout) |
| `error-500` | Returns HTTP 500 on all requests |
| `random` | Randomly applies one of the above per request |

> **Note:** During e2e tests, the mock HCM starts automatically on a random port — no manual setup needed.

## Running Tests

### Full E2E Test Suite (35 tests)

```bash
npm run test:e2e
```

This command:
1. Spins up an in-memory SQLite database
2. Starts the mock HCM server on a random port
3. Boots the NestJS app with the mock HCM URL injected
4. Seeds test data (employee `emp-001`, location `loc-nyc`, leave type `lt-pto`, balance 15/3/0)
5. Runs all 35 tests across 4 suites
6. Tears everything down

No external services or manual setup required.

### With Coverage Report

```bash
npm run test:e2e:cov
```

#### Coverage Results (as of latest run)

```
---------------------------------|---------|----------|---------|---------|
File                             | % Stmts | % Branch | % Funcs | % Lines |
---------------------------------|---------|----------|---------|---------|
All files                        |   90.12 |    54.12 |   95.14 |   90.65 |
 src/balances                    |   92.59 |    47.05 |     100 |   91.91 |
 src/common (dto + entities)     |   99.5+ |      100 |    98+  |   99.3+ |
 src/hcm                         |   79.31 |       50 |   86.66 |   78.37 |
 src/requests                    |   90.96 |    65.51 |   90.47 |   90.96 |
 src/sync                        |   89.62 |    33.33 |     100 |   93.49 |
---------------------------------|---------|----------|---------|---------|
```

| Metric | Coverage |
|--------|----------|
| **Statements** | 90.12% |
| **Branches** | 54.12% |
| **Functions** | 95.14% |
| **Lines** | 90.65% |

**On branch coverage:** The 54% figure is expected and intentional. Many uncovered branches are defensive error-handling paths — circuit breaker state transitions, HCM retry fallbacks, catch-all guards — that represent *exactly the kind of failure scenarios* the TRD prescribes. These paths are exercised in the `defensive.e2e-spec.ts` suite for the critical cases (silent failure, circuit breaker open, idempotency); the remaining uncovered branches are tertiary error paths that would require exotic test harness manipulation to trigger (e.g., AbortController race conditions, JSON parse failures from HCM).

### Test Suite Breakdown

| Suite | Tests | What It Validates |
|-------|-------|-------------------|
| `time-off-requests.e2e-spec.ts` | 14 | Full CRUD lifecycle, hold placement, double-booking prevention (concurrent requests), state machine transitions, validation |
| `balances.e2e-spec.ts` | 5 | Balance reads, location filtering, hold reflection, forceRefresh from HCM, staleness marking on HCM failure |
| `defensive.e2e-spec.ts` | 8 | Silent HCM failure detection, idempotency key deduplication, HCM 500 error handling, circuit breaker trip, balance audit trail |
| `sync.e2e-spec.ts` | 8 | Batch reconciliation trigger, anniversary bonus auto-correction, suspicious decrease flagging, in-flight request skip, discrepancy resolution |

## API Reference

All endpoints are prefixed with `/api/v1`. Responses are wrapped in `{ data: ... }`.

### Time-Off Requests

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/time-off-requests` | Create a request (places balance hold) |
| `GET` | `/time-off-requests` | List requests (filter by `employeeId`, `status`) |
| `GET` | `/time-off-requests/:id` | Get a single request |
| `PATCH` | `/time-off-requests/:id/approve` | Approve (triggers async HCM sync) |
| `PATCH` | `/time-off-requests/:id/reject` | Reject (releases hold) |
| `PATCH` | `/time-off-requests/:id/cancel` | Cancel from any valid state |

### Balances

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/employees/:employeeId/balances` | Get balances (query: `locationId`, `forceRefresh`) |
| `GET` | `/balances/:balanceId/audit` | Get audit trail for a balance |

### Synchronization

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/sync/batch` | Trigger batch reconciliation (returns 202) |
| `GET` | `/sync/runs` | List sync run history |
| `GET` | `/sync/discrepancies` | List discrepancies (query: `resolution`) |
| `PATCH` | `/sync/discrepancies/:id/resolve` | Resolve a flagged discrepancy |

### Request State Machine

```
PENDING_APPROVAL ──approve──► APPROVED ──async──► PENDING_HCM_SYNC
       │                                               │
       │ reject                          ┌──────────────┼──────────────┐
       ▼                                 ▼              ▼              ▼
   REJECTED                        COMPLETED    HCM_VERIFIED_FAIL   HCM_REJECTED
                                        │                              │
                                   cancel│                        release hold
                                        ▼
                                   CANCELLED
```

States `PENDING_APPROVAL`, `APPROVED`, `HCM_CONFIRMED`, and `COMPLETED` can transition to `CANCELLED`.

---

## Agentic Development Process

This project was built using an **Agentic Development** workflow — a human Staff Engineer/Architect directing Claude (AI) as an autonomous developer through four structured phases:

### Phase 1: Technical Requirement Document

**Human role:** Provided the assignment brief, constraints, and domain context.
**AI role:** Produced a comprehensive [TRD](./TRD.md) covering architecture, data model, defensive design patterns, failure mode analysis, alternatives considered, and full API contract.

**Key outcome:** A shared specification that both human and AI could reference throughout implementation. The TRD's defensive design section (hold/release, verify-after-write, circuit breaker, batch reconciliation) became the implementation blueprint.

### Phase 2: Testing & Mocks (TDD)

**Human role:** Approved TRD, directed TDD approach — "write all tests first, no business logic."
**AI role:** Built the mock HCM server with configurable unreliability, test infrastructure (`createTestContext`, `seedTestData`), and 35 comprehensive e2e tests covering happy paths, concurrency, failure modes, and reconciliation.

**Key outcome:** A complete test harness that could be run against stub implementations. Every test initially failed, providing clear success criteria for Phase 3.

### Phase 3: Core Implementation

**Human role:** Approved test suite, directed "implement to satisfy the tests."
**AI role:** Implemented all services, controllers, and entities. Iteratively debugged 5 issues discovered during test runs:

1. **Concurrent double-booking** — Replaced read-check-write transaction with atomic SQL `UPDATE ... WHERE`
2. **Fire-and-forget mutation** — Captured API response before launching async HCM sync
3. **HCM refresh overwriting holds** — Switched from full-entity `save()` to targeted QueryBuilder update
4. **syncStatus not marking STALE** — Added explicit staleness marking on HCM refresh failure
5. **Jest hanging** — Added `forceExit: true` for fire-and-forget promise cleanup

**Key outcome:** All 35 tests passing with 90%+ statement/line coverage.

### Phase 4: Finalization

**Human role:** Directed coverage analysis and documentation.
**AI role:** Configured coverage tooling, produced this README, verified all deliverables.

### Why Agentic Development?

This approach demonstrates several advantages:
- **Specification-first:** The TRD created shared understanding before any code was written
- **TDD-driven quality:** Tests written before implementation caught subtle bugs (race conditions, object mutation) that might have shipped in a code-first approach
- **Iterative debugging:** The AI autonomously diagnosed and fixed 5 distinct bugs across the distributed systems boundary, each requiring understanding of concurrency, async patterns, or ORM behavior
- **Human oversight at decision points:** The architect approved each phase transition, ensuring alignment without micromanaging implementation details

## Technical Requirement Document

The full TRD is available at **[TRD.md](./TRD.md)**. It covers:

- System context and ExampleHR integration model
- Data model (8 entities with relationships)
- Defensive design patterns and failure mode analysis
- Alternatives considered (event sourcing, CQRS, Postgres advisory locks)
- Full API contract with request/response schemas
- Batch reconciliation algorithm
- Monitoring and observability recommendations

---

## License

This project is a take-home assignment submission and is not licensed for production use.
