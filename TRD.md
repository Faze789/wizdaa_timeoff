# Technical Requirement Document (TRD)

## Time-Off Microservice — ExampleHR

| Field          | Value                                         |
|----------------|-----------------------------------------------|
| **Author**     | Staff Engineer / Architect                    |
| **Date**       | 2026-04-24                                    |
| **Status**     | Draft — Awaiting Approval                     |
| **Stack**      | NestJS, SQLite, TypeScript                    |
| **Version**    | 1.0                                           |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture Overview](#2-system-architecture-overview)
3. [Data Model](#3-data-model)
4. [Request Lifecycle & State Machine](#4-request-lifecycle--state-machine)
5. [Defensive Design: Handling an Unreliable HCM](#5-defensive-design-handling-an-unreliable-hcm)
6. [Sync Strategy: Realtime API vs. Batch Processing](#6-sync-strategy-realtime-api-vs-batch-processing)
7. [API Contract](#7-api-contract)
8. [Challenges & Solutions](#8-challenges--solutions)
9. [Alternatives Considered](#9-alternatives-considered)
10. [Testing Strategy](#10-testing-strategy)
11. [Glossary](#11-glossary)

---

## 1. Executive Summary

ExampleHR provides a time-off request interface for employees. The Human Capital Management (HCM) system (e.g., Workday, SAP) is the **source of truth** for employment data and leave balances. Our microservice sits between these two systems and must solve a fundamental distributed-systems problem: **maintaining balance integrity across two independently-mutating data stores, where the authoritative store (HCM) is unreliable in its error reporting.**

The core design principle of this service is **Defense in Depth**. We never trust a single layer of validation. Every critical operation — balance check, deduction, sync — is verified through multiple independent mechanisms, because the HCM "may not always" report errors back to us.

### Key Design Decisions (Summary)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Sync model | Hybrid (Realtime + Batch) | Realtime for hot-path responsiveness; batch for drift correction |
| Local balance cache | Yes, with staleness tracking | Instant employee feedback; reduced HCM load |
| Balance reservation | Hold/release pattern | Prevents double-booking during approval window |
| HCM failure handling | Verify-After-Write + Reconciliation | Defense against silent HCM failures |
| Idempotency | Client-generated idempotency keys | Prevents double-deductions on retries/timeouts |

---

## 2. System Architecture Overview

### 2.1 High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                          ExampleHR Platform                         │
│                                                                      │
│  ┌──────────┐     ┌──────────────────────────────────────────────┐   │
│  │ Frontend  │────▶│         Time-Off Microservice               │   │
│  │  (SPA)    │◀────│                                              │   │
│  └──────────┘     │  ┌────────────┐  ┌───────────────────────┐   │   │
│                    │  │ Request    │  │ Balance               │   │   │
│                    │  │ Manager    │  │ Manager               │   │   │
│                    │  └─────┬──────┘  └──────┬────────────────┘   │   │
│                    │        │                 │                    │   │
│                    │  ┌─────▼─────────────────▼────────────────┐  │   │
│                    │  │          HCM Integration Layer          │  │   │
│                    │  │  ┌──────────┐ ┌───────┐ ┌──────────┐   │  │   │
│                    │  │  │ Realtime │ │Circuit│ │  Retry   │   │  │   │
│                    │  │  │ Client   │ │Breaker│ │  Queue   │   │  │   │
│                    │  │  └──────────┘ └───────┘ └──────────┘   │  │   │
│                    │  └────────────────┬───────────────────────┘  │   │
│                    │                   │                           │   │
│                    │  ┌────────────────▼───────────────────────┐  │   │
│                    │  │        Reconciliation Engine            │  │   │
│                    │  │  (Batch sync + Discrepancy detection)  │  │   │
│                    │  └───────────────────────────────────────┘   │   │
│                    │                                              │   │
│                    │  ┌──────────────────────────────────────┐    │   │
│                    │  │           SQLite Database              │   │   │
│                    │  │  (Balances, Requests, Audit Log)      │   │   │
│                    │  └──────────────────────────────────────┘    │   │
│                    └──────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
                                    │
                                    │ HTTPS
                                    ▼
                    ┌──────────────────────────────┐
                    │    HCM System (Source of      │
                    │    Truth)                     │
                    │                              │
                    │  • Realtime API (GET/POST)   │
                    │  • Batch endpoint (full dump) │
                    │  • Error reporting: UNRELIABLE│
                    └──────────────────────────────┘
```

### 2.2 Component Responsibilities

| Component | Responsibility |
|-----------|---------------|
| **Request Manager** | Orchestrates the time-off request lifecycle (create, approve, reject, cancel). Enforces the state machine. |
| **Balance Manager** | Maintains the local balance cache. Applies holds/releases. Computes available balance. |
| **HCM Integration Layer** | All communication with HCM. Encapsulates retry logic, circuit breaker, and response validation. |
| **Reconciliation Engine** | Scheduled batch sync. Detects and flags discrepancies between local cache and HCM. |
| **Audit Log** | Immutable record of every balance mutation and its source, for debugging and compliance. |

### 2.3 Data Flow: Employee Submits a Time-Off Request

```
Employee          Microservice             HCM
   │                   │                    │
   │  1. POST /request │                    │
   │──────────────────▶│                    │
   │                   │                    │
   │                   │ 2. Local pre-check │
   │                   │    (cached balance │
   │                   │     - pending holds│
   │                   │     ≥ requested?)  │
   │                   │                    │
   │                   │ 3. GET balance     │
   │                   │───────────────────▶│
   │                   │◀───────────────────│
   │                   │                    │
   │                   │ 4. Compare local   │
   │                   │    vs HCM balance  │
   │                   │    → refresh cache │
   │                   │                    │
   │                   │ 5. Create HOLD on  │
   │                   │    local balance   │
   │                   │                    │
   │  6. 201 Created   │                    │
   │◀──────────────────│  Status:           │
   │   (PENDING_       │  PENDING_APPROVAL  │
   │    APPROVAL)      │                    │
   │                   │                    │
```

---

## 3. Data Model

### 3.1 Entity-Relationship Diagram

```
┌──────────────┐       ┌──────────────────┐       ┌──────────────┐
│  employees   │       │    balances       │       │  locations   │
│──────────────│       │──────────────────│       │──────────────│
│ PK id        │──┐    │ PK id            │    ┌──│ PK id        │
│ hcm_employee │  │    │ FK employee_id   │────┘  │ hcm_location │
│   _id        │  └───▶│ FK location_id   │       │   _id        │
│ email        │       │ FK leave_type_id │──┐    │ name         │
│ name         │       │ entitled_days    │  │    └──────────────┘
└──────────────┘       │ used_days        │  │
                       │ pending_days     │  │    ┌──────────────┐
                       │ last_synced_at   │  │    │ leave_types  │
                       │ hcm_balance_hash │  └───▶│──────────────│
                       │ sync_status      │       │ PK id        │
                       └──────────────────┘       │ name         │
                              │                   │ description  │
                              │                   └──────────────┘
                              │
              ┌───────────────┴───────────────┐
              │                               │
     ┌────────▼─────────┐        ┌────────────▼──────────┐
     │ time_off_requests │        │  balance_audit_log    │
     │──────────────────│        │──────────────────────│
     │ PK id            │        │ PK id                │
     │ FK employee_id   │        │ FK balance_id        │
     │ FK location_id   │        │ previous_entitled    │
     │ FK leave_type_id │        │ previous_used        │
     │ FK balance_id    │        │ new_entitled         │
     │ start_date       │        │ new_used             │
     │ end_date         │        │ change_source        │
     │ days_requested   │        │ change_reason        │
     │ status           │        │ idempotency_key      │
     │ idempotency_key  │        │ created_at           │
     │ created_by       │        └──────────────────────┘
     │ approved_by      │
     │ rejection_reason │
     │ created_at       │
     │ updated_at       │
     └──────────────────┘
```

### 3.2 SQLite Schema

```sql
-- Employees cached from HCM
CREATE TABLE employees (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    hcm_employee_id TEXT NOT NULL UNIQUE,
    email           TEXT NOT NULL,
    name            TEXT NOT NULL,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Locations (office/branch)
CREATE TABLE locations (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    hcm_location_id TEXT NOT NULL UNIQUE,
    name            TEXT NOT NULL,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Types of leave (PTO, Sick, Bereavement, etc.)
CREATE TABLE leave_types (
    id          TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    name        TEXT NOT NULL UNIQUE,
    description TEXT
);

-- Per-employee, per-location, per-leave-type balance
-- This is our LOCAL CACHE of HCM's source-of-truth data
CREATE TABLE balances (
    id               TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    employee_id      TEXT NOT NULL REFERENCES employees(id),
    location_id      TEXT NOT NULL REFERENCES locations(id),
    leave_type_id    TEXT NOT NULL REFERENCES leave_types(id),

    -- Balance components
    entitled_days    REAL NOT NULL DEFAULT 0,   -- Total days granted by HCM
    used_days        REAL NOT NULL DEFAULT 0,   -- Days confirmed deducted in HCM
    pending_days     REAL NOT NULL DEFAULT 0,   -- Days held by in-flight requests (not yet in HCM)

    -- Sync metadata
    last_synced_at   DATETIME,                  -- When we last confirmed this with HCM
    hcm_balance_hash TEXT,                      -- Hash of last known HCM state, for drift detection
    sync_status      TEXT NOT NULL DEFAULT 'SYNCED'
                     CHECK(sync_status IN ('SYNCED', 'STALE', 'DIVERGED', 'SYNC_ERROR')),

    -- Constraints
    UNIQUE(employee_id, location_id, leave_type_id),
    CHECK(entitled_days >= 0),
    CHECK(used_days >= 0),
    CHECK(pending_days >= 0)
);

-- Derived field (not stored, computed in queries):
--   available_days = entitled_days - used_days - pending_days

-- Time-off requests
CREATE TABLE time_off_requests (
    id               TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    employee_id      TEXT NOT NULL REFERENCES employees(id),
    location_id      TEXT NOT NULL REFERENCES locations(id),
    leave_type_id    TEXT NOT NULL REFERENCES leave_types(id),
    balance_id       TEXT NOT NULL REFERENCES balances(id),

    start_date       DATE NOT NULL,
    end_date         DATE NOT NULL,
    days_requested   REAL NOT NULL,
    reason           TEXT,

    -- State machine
    status           TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
                     CHECK(status IN (
                         'PENDING_APPROVAL',
                         'APPROVED',
                         'PENDING_HCM_SYNC',
                         'HCM_CONFIRMED',
                         'HCM_REJECTED',
                         'HCM_VERIFICATION_FAILED',
                         'REJECTED',
                         'CANCELLED',
                         'COMPLETED'
                     )),

    -- Defensive design fields
    idempotency_key     TEXT NOT NULL UNIQUE,      -- Prevents double-deductions on retry
    hcm_confirmation_id TEXT,                      -- Tracking ID from HCM after deduction
    hcm_synced_at       DATETIME,                  -- When HCM confirmed the deduction
    verified_after_sync BOOLEAN DEFAULT FALSE,     -- Did we re-read HCM balance after deduction?
    verification_match  BOOLEAN,                   -- Did the post-deduction balance match expectations?

    -- Approval
    created_by       TEXT NOT NULL,
    approved_by      TEXT,
    approved_at      DATETIME,
    rejection_reason TEXT,

    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at       DATETIME DEFAULT CURRENT_TIMESTAMP,

    CHECK(end_date >= start_date),
    CHECK(days_requested > 0)
);

-- Immutable audit trail for every balance mutation
CREATE TABLE balance_audit_log (
    id                TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    balance_id        TEXT NOT NULL REFERENCES balances(id),
    request_id        TEXT REFERENCES time_off_requests(id),

    -- Snapshot before and after
    previous_entitled REAL NOT NULL,
    previous_used     REAL NOT NULL,
    previous_pending  REAL NOT NULL,
    new_entitled      REAL NOT NULL,
    new_used          REAL NOT NULL,
    new_pending       REAL NOT NULL,

    -- What caused this change
    change_source     TEXT NOT NULL
                      CHECK(change_source IN (
                          'REQUEST_CREATED',        -- Hold placed
                          'REQUEST_APPROVED',        -- Status change only (hold remains)
                          'REQUEST_CANCELLED',       -- Hold released
                          'REQUEST_REJECTED',        -- Hold released
                          'HCM_SYNC_CONFIRMED',      -- Hold converted to used_days
                          'HCM_SYNC_FAILED',         -- Hold released, flagged
                          'BATCH_RECONCILIATION',    -- Batch sync corrected drift
                          'REALTIME_REFRESH',        -- Ad-hoc balance refresh from HCM
                          'MANUAL_ADJUSTMENT'        -- Admin override
                      )),
    change_reason     TEXT,
    idempotency_key   TEXT,

    created_at        DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Tracks batch sync runs
CREATE TABLE sync_runs (
    id                TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    sync_type         TEXT NOT NULL CHECK(sync_type IN ('BATCH_FULL', 'BATCH_DELTA', 'MANUAL')),
    status            TEXT NOT NULL CHECK(status IN ('RUNNING', 'COMPLETED', 'FAILED', 'PARTIAL')),
    records_received  INTEGER DEFAULT 0,
    records_updated   INTEGER DEFAULT 0,
    discrepancies     INTEGER DEFAULT 0,
    error_message     TEXT,
    started_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at      DATETIME
);

-- Discrepancies found during reconciliation
CREATE TABLE discrepancies (
    id               TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    sync_run_id      TEXT REFERENCES sync_runs(id),
    balance_id       TEXT NOT NULL REFERENCES balances(id),
    local_entitled   REAL NOT NULL,
    local_used       REAL NOT NULL,
    hcm_entitled     REAL NOT NULL,
    hcm_used         REAL NOT NULL,
    resolution       TEXT CHECK(resolution IN ('AUTO_CORRECTED', 'FLAGGED', 'MANUAL_RESOLVED', NULL)),
    resolved_at      DATETIME,
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for common query patterns
CREATE INDEX idx_balances_employee_location ON balances(employee_id, location_id);
CREATE INDEX idx_requests_employee_status ON time_off_requests(employee_id, status);
CREATE INDEX idx_requests_status ON time_off_requests(status);
CREATE INDEX idx_audit_balance ON balance_audit_log(balance_id, created_at);
CREATE INDEX idx_discrepancies_unresolved ON discrepancies(resolution) WHERE resolution IS NULL;
```

### 3.3 Key Data Model Design Decisions

| Decision | Rationale |
|----------|-----------|
| **`pending_days` as a separate column** | Implements the Hold/Release pattern. `available = entitled - used - pending`. Holds are local-only and never sent to HCM until approval and sync. This prevents double-booking. |
| **`hcm_balance_hash`** | SHA-256 of the HCM response payload. During reconciliation, we compare hashes to detect drift without parsing the full payload. Cheap staleness check. |
| **`sync_status` enum** | Makes it explicit when a balance is stale or diverged. The UI can show a warning badge. Downstream logic can decide whether to trust the cache or force a refresh. |
| **`idempotency_key` on requests** | Client-generated UUID. If HCM times out and we retry the deduction, HCM (or our integration layer) uses this to deduplicate. Prevents the most dangerous failure mode: double-deduction. |
| **`verified_after_sync` + `verification_match`** | The "Verify-After-Write" pattern. After HCM confirms a deduction, we re-read the balance. If the numbers don't add up, we flag it. This catches silent HCM failures. |
| **`REAL` for days** | Supports half-day and fractional leave. `REAL` over `INTEGER` for this reason. |

---

## 4. Request Lifecycle & State Machine

### 4.1 State Diagram

```
                ┌─────────────────┐
                │ PENDING_APPROVAL │◀──────────── Employee creates request
                └────────┬────────┘               (hold placed on local balance)
                         │
              ┌──────────┼──────────┐
              │          │          │
              ▼          │          ▼
        ┌──────────┐     │    ┌──────────┐
        │ REJECTED │     │    │CANCELLED │
        └──────────┘     │    └──────────┘
        (hold released)  │    (hold released)
                         │
                         ▼
                  ┌────────────┐
                  │  APPROVED   │◀──────────── Manager approves
                  └──────┬─────┘
                         │
                         ▼
               ┌──────────────────┐
               │ PENDING_HCM_SYNC │◀─────────── System initiates HCM deduction
               └────────┬─────────┘
                         │
           ┌─────────────┼──────────────┐
           │             │              │
           ▼             ▼              ▼
   ┌──────────────┐ ┌─────────┐ ┌───────────────────────┐
   │ HCM_REJECTED │ │  HCM_   │ │ HCM_VERIFICATION_     │
   │              │ │CONFIRMED│ │ FAILED                  │
   └──────────────┘ └────┬────┘ └───────────────────────┘
   (hold released;       │      (HCM said OK but post-
    notify employee)     │       verification failed;
                         │       flagged for review)
                         ▼
                  ┌────────────┐
                  │ COMPLETED   │
                  └────────────┘
                  (hold converted
                   to used_days)
```

### 4.2 State Transition Rules

| From | To | Trigger | Side Effects |
|------|----|---------|-------------|
| — | `PENDING_APPROVAL` | Employee submits request | Place hold: `pending_days += days_requested`. Refresh balance from HCM realtime API. |
| `PENDING_APPROVAL` | `REJECTED` | Manager rejects | Release hold: `pending_days -= days_requested`. |
| `PENDING_APPROVAL` | `CANCELLED` | Employee cancels | Release hold: `pending_days -= days_requested`. |
| `PENDING_APPROVAL` | `APPROVED` | Manager approves | No balance change (hold remains). Enqueue HCM sync job. |
| `APPROVED` | `PENDING_HCM_SYNC` | Sync job starts | Call HCM deduction API with idempotency key. |
| `PENDING_HCM_SYNC` | `HCM_CONFIRMED` | HCM returns success AND post-verification passes | Convert hold: `pending_days -= days_requested`, `used_days += days_requested`. |
| `PENDING_HCM_SYNC` | `HCM_REJECTED` | HCM returns explicit error | Release hold. Notify employee + manager. Log discrepancy. |
| `PENDING_HCM_SYNC` | `HCM_VERIFICATION_FAILED` | HCM returns success BUT post-verification shows mismatch | Hold remains. Flag for admin review. Alert. |
| `HCM_CONFIRMED` | `COMPLETED` | Automatic | Terminal state. |
| `COMPLETED` | `CANCELLED` | Employee cancels approved leave | Reverse: `used_days -= days_requested`. Send reversal to HCM. |

### 4.3 The Hold/Release Pattern (Detailed)

This pattern is borrowed from payment systems (authorization holds). It solves the **approval window problem**: between when an employee requests time off and when a manager approves, the balance must reflect the pending request to prevent over-commitment.

```
Example timeline:

  Balance state: entitled=10, used=3, pending=0, available=7

  T1: Employee requests 2 days
      → pending=2, available=5
      → Other requests now see 5 days available, not 7

  T2: Manager approves
      → pending still 2, available still 5 (no change)

  T3: HCM confirms deduction
      → pending=0, used=5, available=5
      → Hold converted to used

  ALT-T2: Manager rejects
      → pending=0, available=7
      → Hold released
```

---

## 5. Defensive Design: Handling an Unreliable HCM

This section is the core architectural challenge. The HCM **may** return errors, but this is **not guaranteed**. We must design for the case where HCM silently accepts invalid operations or silently fails valid ones.

### 5.1 Threat Model: What Can Go Wrong

| # | Failure Mode | Severity | Our Defense |
|---|-------------|----------|-------------|
| F1 | HCM accepts a deduction but doesn't actually apply it | **Critical** | Verify-After-Write |
| F2 | HCM returns HTTP 200 but the balance wasn't deducted | **Critical** | Post-deduction balance read + math check |
| F3 | HCM times out (neither success nor failure) | **High** | Idempotency key + retry with backoff |
| F4 | HCM balance changes independently (anniversary bonus, yearly reset) | **Medium** | Batch reconciliation + realtime refresh on read |
| F5 | HCM returns 200 for invalid dimension combination (wrong location/leave type) | **High** | Pre-validate dimensions against cached config; verify-after-write |
| F6 | Two requests race against the same balance | **Medium** | Local hold prevents double-booking; HCM call is serialized per balance via queue |
| F7 | Batch sync runs while a deduction is in-flight | **Medium** | Sync-lock per balance; in-flight requests excluded from reconciliation |
| F8 | HCM is down entirely | **Medium** | Circuit breaker; degrade gracefully (show cached data with staleness warning) |

### 5.2 Defense Layer 1: Local Pre-Validation

Before calling HCM, we validate locally. This provides **instant feedback** to the employee and catches obvious issues without network overhead.

```
Pre-validation checks:
  1. Balance exists for (employee, location, leave_type)
  2. available_days = entitled_days - used_days - pending_days ≥ days_requested
  3. Date range is valid (no overlap with existing requests)
  4. Leave type is valid for this location
```

**Important**: Local pre-validation is a **performance optimization and UX improvement**, not a security boundary. It catches ~95% of invalid requests cheaply. But it is NOT sufficient alone because our cache can be stale.

### 5.3 Defense Layer 2: HCM Realtime Pre-Check

On request creation, after local pre-check passes, we call HCM's realtime API to **refresh the cached balance** before placing the hold.

```typescript
// Pseudocode for request creation
async createRequest(dto: CreateRequestDto): Promise<TimeOffRequest> {
    // Layer 1: Local pre-check (fast, cached)
    const balance = await this.balanceService.getLocal(dto.employeeId, dto.locationId, dto.leaveTypeId);
    if (balance.available < dto.daysRequested) {
        throw new InsufficientBalanceError('Local check failed');
    }

    // Layer 2: Refresh from HCM (slower, authoritative)
    const hcmBalance = await this.hcmClient.getBalance(dto.employeeId, dto.locationId, dto.leaveTypeId);
    await this.balanceService.refreshFromHcm(balance.id, hcmBalance);

    // Re-check after refresh
    const refreshedBalance = await this.balanceService.getLocal(balance.id);
    if (refreshedBalance.available < dto.daysRequested) {
        throw new InsufficientBalanceError('HCM balance insufficient after refresh');
    }

    // Place hold and create request
    return this.requestService.createWithHold(dto, refreshedBalance);
}
```

### 5.4 Defense Layer 3: Verify-After-Write (Critical)

This is the **most important defensive mechanism**. After HCM confirms a deduction, we do NOT blindly trust it. We **re-read the balance from HCM** and verify the math.

```
Verify-After-Write Protocol:

  1. Record expected_balance = current_hcm_balance - days_requested
  2. Send deduction to HCM with idempotency_key
  3. HCM responds 200 OK
  4. Wait brief settling period (configurable, default 500ms)
  5. GET balance from HCM realtime API
  6. Compare:
     - If hcm_balance ≈ expected_balance (within tolerance of ±0.1 days): CONFIRMED ✓
     - If hcm_balance ≈ old_balance (unchanged): SILENT FAILURE — flag as HCM_VERIFICATION_FAILED ✗
     - If hcm_balance is some other value: CONCURRENT MUTATION — flag for review ⚠
```

**Why a tolerance?** Fractional-day rounding between systems. A 0.1-day tolerance prevents false alarms from floating-point differences.

**Why a settling period?** Some HCM systems process mutations asynchronously even though they return 200 synchronously. A brief wait increases verification accuracy.

### 5.5 Defense Layer 4: Idempotency Keys

Every mutation sent to HCM carries a client-generated idempotency key (UUID v4). This handles:

- **Timeout + retry**: If HCM times out, we retry. The idempotency key ensures HCM deduplicates.
- **Network partition**: If our process crashes between sending and receiving, the recovery process can safely re-send.
- **Double-submit**: If the approval flow fires twice due to a bug, the same key prevents double-deduction.

```
Idempotency key lifecycle:
  1. Generated at request creation time, stored in time_off_requests.idempotency_key
  2. Sent as header (Idempotency-Key) on every HCM mutation call
  3. Logged in balance_audit_log for traceability
```

**If HCM doesn't support idempotency keys**: Our integration layer maintains a local sent-request log. Before sending a deduction, it checks whether a deduction with the same key was already sent and what the outcome was. This is a **client-side idempotency guard**.

### 5.6 Defense Layer 5: Batch Reconciliation

Even with all the above, drift will accumulate. External events (anniversary bonuses, yearly resets, manual HR adjustments) change HCM balances without notifying us. The batch reconciliation catches this.

```
Reconciliation schedule: Every 6 hours (configurable)

Process:
  1. Call HCM batch endpoint → receive full corpus of balances
  2. For each (employee, location, leave_type):
     a. Skip if balance has an in-flight request (PENDING_HCM_SYNC)
     b. Compare HCM entitled/used with our cached entitled/used
     c. If match: update last_synced_at, sync_status = SYNCED
     d. If mismatch AND no pending holds:
        → Auto-correct local cache to match HCM
        → Log to balance_audit_log with source = BATCH_RECONCILIATION
        → Log to discrepancies table
     e. If mismatch AND pending holds exist:
        → Flag as DIVERGED (don't auto-correct, could be an in-flight mutation)
        → Create discrepancy record for admin review
  3. Update sync_runs table with results
```

### 5.7 Defense Layer 6: Circuit Breaker

When HCM is unhealthy, we degrade gracefully rather than cascading failures.

```
Circuit Breaker Configuration:
  - Failure threshold: 5 failures in 60 seconds
  - Open state duration: 30 seconds
  - Half-open: Allow 1 probe request

When circuit is OPEN:
  - Balance reads: Serve from cache with "stale" indicator
  - Request creation: Still allowed (hold placed locally) but HCM pre-check skipped
  - Request approval: Queued for deduction when circuit closes
  - Balance writes: Queued in retry queue
```

### 5.8 Summary: Defense Matrix

```
                    ┌─────────────┐
                    │   Request    │
                    │   Created    │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 1   │ Local Pre-  │  Fast reject of obviously invalid requests
                    │ Validation  │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 2   │ HCM Realtime│  Refresh cache, catch stale-data errors
                    │ Pre-Check   │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 3   │ Hold/Release│  Prevent double-booking during approval window
                    │ Pattern     │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 4   │ Idempotent  │  Prevent double-deduction on retry
                    │ HCM Call    │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 5   │ Verify-After│  Catch silent HCM failures
                    │ -Write      │
                    └──────┬──────┘
                           │
                    ┌──────▼──────┐
          Layer 6   │ Batch       │  Catch drift from external mutations
                    │ Reconcile   │
                    └─────────────┘
```

---

## 6. Sync Strategy: Realtime API vs. Batch Processing

### 6.1 Hybrid Sync Model

We use **both** sync mechanisms, each for what it does best:

| Mechanism | Used For | Frequency | Direction |
|-----------|----------|-----------|-----------|
| **Realtime API** | Point reads during request creation; deduction writes after approval | On-demand | Bidirectional |
| **Batch Endpoint** | Full reconciliation; catching drift from external mutations | Scheduled (every 6 hours) + on-demand | HCM → ExampleHR |

### 6.2 Why Hybrid?

**Realtime-only** would miss external mutations entirely. We'd never know about anniversary bonuses until the next time that employee happens to create a request.

**Batch-only** would mean employees see stale data for up to 6 hours. A request created right before a batch sync could be validated against outdated balance data. Also, batch doesn't help with write confirmation — we'd have to wait for the next batch run to know if our deduction went through.

**Hybrid** gives us the best of both:
- Realtime ensures the hot path (request creation, deduction) uses fresh data
- Batch ensures we eventually converge even when we miss realtime events

### 6.3 Realtime API Integration Details

```
Endpoints we call on HCM:

GET  /api/hcm/balances?employeeId={}&locationId={}&leaveTypeId={}
  → Returns: { entitled: number, used: number, asOf: ISO8601 }
  → Called: On request creation (pre-check), after deduction (verify-after-write)

POST /api/hcm/deductions
  → Body: { employeeId, locationId, leaveTypeId, days, idempotencyKey, effectiveDate }
  → Returns: { confirmationId: string, newBalance: { entitled, used } }
  → Called: After manager approval

POST /api/hcm/reversals
  → Body: { confirmationId, idempotencyKey }
  → Returns: { success: boolean }
  → Called: On cancellation of confirmed requests
```

### 6.4 Batch Endpoint Integration Details

```
HCM Batch Endpoint:

POST /api/hcm/batch/balances (or webhook-triggered push)
  → Returns: Array<{
      employeeId, locationId, leaveTypeId,
      entitled, used, asOf
    }>
  → Called: Every 6 hours by our scheduled job
  → Processing: Stream/chunk to avoid memory pressure on large datasets
```

### 6.5 Sync Conflict Resolution Rules

When batch reconciliation finds a discrepancy, we apply these rules:

| Scenario | Resolution | Rationale |
|----------|------------|-----------|
| HCM entitled > local entitled, no pending holds | Auto-correct local to HCM value | Likely anniversary bonus or yearly reset. HCM is source of truth. |
| HCM used > local used, no pending holds | Auto-correct local to HCM value | Time-off booked through another system. |
| HCM used < local used, no pending holds | Flag for review (do NOT auto-correct) | Possible reversal we don't know about. Could also be HCM bug. Needs human review. |
| Any discrepancy with pending holds | Flag for review (do NOT auto-correct) | In-flight requests make it ambiguous. Wait for request to settle. |

---

## 7. API Contract

### 7.1 Base URL and Conventions

```
Base URL: /api/v1
Content-Type: application/json
Auth: Bearer token (JWT) — assumed provided by ExampleHR auth layer
Pagination: cursor-based (?cursor=xxx&limit=20)
Errors: RFC 7807 Problem Details format
```

### 7.2 Endpoints

#### 7.2.1 Balances

**GET `/api/v1/employees/:employeeId/balances`**

Returns all balances for an employee, optionally filtered by location.

```
Query Parameters:
  - locationId (optional): Filter to a specific location
  - forceRefresh (optional, boolean): If true, fetches from HCM before responding

Response 200:
{
  "data": [
    {
      "id": "bal_abc123",
      "employeeId": "emp_001",
      "locationId": "loc_nyc",
      "leaveType": { "id": "lt_pto", "name": "PTO" },
      "entitled": 15.0,
      "used": 3.0,
      "pending": 2.0,
      "available": 10.0,          // computed: entitled - used - pending
      "lastSyncedAt": "2026-04-24T10:00:00Z",
      "syncStatus": "SYNCED",     // SYNCED | STALE | DIVERGED | SYNC_ERROR
      "isFresh": true             // true if synced within last 15 minutes
    }
  ]
}
```

#### 7.2.2 Time-Off Requests

**POST `/api/v1/time-off-requests`**

Create a new time-off request. Places a hold on the balance.

```
Request Body:
{
  "employeeId": "emp_001",
  "locationId": "loc_nyc",
  "leaveTypeId": "lt_pto",
  "startDate": "2026-05-01",
  "endDate": "2026-05-02",
  "daysRequested": 2.0,
  "reason": "Family vacation"
}

Response 201:
{
  "data": {
    "id": "req_xyz789",
    "status": "PENDING_APPROVAL",
    "daysRequested": 2.0,
    "balanceAfterHold": {
      "entitled": 15.0,
      "used": 3.0,
      "pending": 4.0,             // previous pending + new hold
      "available": 8.0
    },
    "createdAt": "2026-04-24T14:30:00Z"
  }
}

Error 409 (Insufficient Balance):
{
  "type": "https://examplehr.com/errors/insufficient-balance",
  "title": "Insufficient Balance",
  "status": 409,
  "detail": "Requested 2.0 days but only 1.5 available (entitled: 15.0, used: 10.5, pending: 3.0)",
  "balanceSummary": { "entitled": 15.0, "used": 10.5, "pending": 3.0, "available": 1.5 }
}
```

**GET `/api/v1/time-off-requests`**

List requests with filtering.

```
Query Parameters:
  - employeeId (optional)
  - status (optional, comma-separated): e.g., "PENDING_APPROVAL,APPROVED"
  - startDateFrom (optional): ISO date
  - startDateTo (optional): ISO date
  - cursor (optional)
  - limit (optional, default 20, max 100)

Response 200:
{
  "data": [ ...requests ],
  "pagination": {
    "nextCursor": "eyJ...",
    "hasMore": true
  }
}
```

**GET `/api/v1/time-off-requests/:id`**

Get a single request with full details.

```
Response 200:
{
  "data": {
    "id": "req_xyz789",
    "employeeId": "emp_001",
    "locationId": "loc_nyc",
    "leaveType": { "id": "lt_pto", "name": "PTO" },
    "startDate": "2026-05-01",
    "endDate": "2026-05-02",
    "daysRequested": 2.0,
    "status": "PENDING_APPROVAL",
    "reason": "Family vacation",
    "createdBy": "emp_001",
    "approvedBy": null,
    "approvedAt": null,
    "hcmConfirmationId": null,
    "hcmSyncedAt": null,
    "verifiedAfterSync": false,
    "createdAt": "2026-04-24T14:30:00Z",
    "updatedAt": "2026-04-24T14:30:00Z"
  }
}
```

**PATCH `/api/v1/time-off-requests/:id/approve`**

Manager approves a request. Triggers async HCM deduction.

```
Request Body:
{
  "approvedBy": "mgr_002"
}

Response 200:
{
  "data": {
    "id": "req_xyz789",
    "status": "APPROVED",
    "approvedBy": "mgr_002",
    "approvedAt": "2026-04-24T15:00:00Z"
  }
}

Error 409: Request not in PENDING_APPROVAL state
Error 422: Balance has become DIVERGED since request creation
```

**PATCH `/api/v1/time-off-requests/:id/reject`**

Manager rejects a request. Releases the balance hold.

```
Request Body:
{
  "rejectedBy": "mgr_002",
  "reason": "Team coverage conflict"
}

Response 200:
{
  "data": {
    "id": "req_xyz789",
    "status": "REJECTED",
    "rejectionReason": "Team coverage conflict"
  }
}
```

**PATCH `/api/v1/time-off-requests/:id/cancel`**

Employee or manager cancels a request. Behavior depends on current status.

```
Request Body:
{
  "cancelledBy": "emp_001",
  "reason": "Plans changed"
}

Response 200:
{
  "data": {
    "id": "req_xyz789",
    "status": "CANCELLED",
    "previousStatus": "PENDING_APPROVAL"
  }
}

Note: If the request was HCM_CONFIRMED/COMPLETED, cancellation triggers
an HCM reversal call. The response will indicate the reversal is pending.
```

#### 7.2.3 Sync & Reconciliation

**POST `/api/v1/sync/batch`**

Manually trigger a batch reconciliation.

```
Response 202:
{
  "data": {
    "syncRunId": "sync_001",
    "status": "RUNNING",
    "startedAt": "2026-04-24T16:00:00Z"
  }
}
```

**GET `/api/v1/sync/runs`**

List sync run history.

```
Response 200:
{
  "data": [
    {
      "id": "sync_001",
      "syncType": "BATCH_FULL",
      "status": "COMPLETED",
      "recordsReceived": 1500,
      "recordsUpdated": 23,
      "discrepancies": 2,
      "startedAt": "2026-04-24T10:00:00Z",
      "completedAt": "2026-04-24T10:02:15Z"
    }
  ]
}
```

**GET `/api/v1/sync/discrepancies`**

List unresolved discrepancies.

```
Query Parameters:
  - resolution (optional): "AUTO_CORRECTED" | "FLAGGED" | "MANUAL_RESOLVED" | "unresolved"

Response 200:
{
  "data": [
    {
      "id": "disc_001",
      "balanceId": "bal_abc123",
      "employeeId": "emp_001",
      "localEntitled": 15.0,
      "localUsed": 5.0,
      "hcmEntitled": 17.0,        // HCM gave 2 bonus days
      "hcmUsed": 5.0,
      "resolution": null,
      "createdAt": "2026-04-24T10:01:00Z"
    }
  ]
}
```

**PATCH `/api/v1/sync/discrepancies/:id/resolve`**

Admin manually resolves a discrepancy.

```
Request Body:
{
  "resolution": "MANUAL_RESOLVED",
  "action": "ACCEPT_HCM",          // ACCEPT_HCM | ACCEPT_LOCAL | CUSTOM
  "customEntitled": null,           // Only for CUSTOM action
  "customUsed": null,
  "reason": "Confirmed anniversary bonus with HR"
}

Response 200: { "data": { ...updated discrepancy } }
```

#### 7.2.4 Audit

**GET `/api/v1/balances/:balanceId/audit`**

Returns the immutable audit trail for a balance.

```
Response 200:
{
  "data": [
    {
      "id": "audit_001",
      "balanceId": "bal_abc123",
      "requestId": "req_xyz789",
      "previousState": { "entitled": 15.0, "used": 3.0, "pending": 0.0 },
      "newState": { "entitled": 15.0, "used": 3.0, "pending": 2.0 },
      "changeSource": "REQUEST_CREATED",
      "changeReason": "Hold placed for request req_xyz789",
      "createdAt": "2026-04-24T14:30:00Z"
    }
  ]
}
```

### 7.3 Error Response Format (RFC 7807)

All errors follow the Problem Details specification:

```json
{
  "type": "https://examplehr.com/errors/{error-type}",
  "title": "Human-readable error title",
  "status": 409,
  "detail": "Specific error message with context",
  "instance": "/api/v1/time-off-requests/req_xyz789",
  "traceId": "trace_abc123"
}
```

| Status | Error Type | When |
|--------|-----------|------|
| 400 | `validation-error` | Invalid input (bad dates, negative days, etc.) |
| 404 | `not-found` | Resource doesn't exist |
| 409 | `insufficient-balance` | Not enough available days |
| 409 | `invalid-state-transition` | E.g., trying to approve an already-rejected request |
| 422 | `balance-diverged` | Balance marked DIVERGED; action blocked until resolved |
| 502 | `hcm-unavailable` | HCM call failed and circuit breaker is open |
| 504 | `hcm-timeout` | HCM call timed out |

---

## 8. Challenges & Solutions

### 8.1 Challenge: Race Conditions on Balance

**Scenario**: Employee has 5 available days. They submit two 3-day requests near-simultaneously from two browser tabs.

**Solution**: The Hold/Release pattern with SQLite's serialized writes.

```sql
-- Atomic hold placement (within a transaction)
BEGIN IMMEDIATE;

SELECT entitled_days - used_days - pending_days AS available
FROM balances
WHERE id = ? AND (entitled_days - used_days - pending_days) >= ?;

-- Only if the SELECT returned a row (sufficient balance)
UPDATE balances SET pending_days = pending_days + ?, updated_at = CURRENT_TIMESTAMP
WHERE id = ?;

COMMIT;
```

SQLite's `BEGIN IMMEDIATE` acquires a write lock before the read, preventing TOCTOU (time-of-check-to-time-of-use) races. The first request acquires the lock, places its hold (available drops to 2), and the second request's SELECT sees only 2 available days — insufficient for 3.

### 8.2 Challenge: HCM Silent Failures

**Scenario**: We send a deduction for 2 days. HCM returns 200 OK. But the balance is unchanged.

**Solution**: Verify-After-Write (Section 5.4). We re-read the balance and compare:

```
expected = previous_hcm_balance - days_deducted
actual   = GET /api/hcm/balances

if |actual - expected| > TOLERANCE:
    mark request as HCM_VERIFICATION_FAILED
    create discrepancy record
    alert admin
    DO NOT release the local hold (keep it as a safety buffer)
```

The request sits in `HCM_VERIFICATION_FAILED` until an admin reviews it. The hold remains in place, preventing the employee from over-committing against a potentially incorrect balance.

### 8.3 Challenge: External Balance Mutations

**Scenario**: HCM adds 5 bonus days for an employee's work anniversary. Our cache doesn't know.

**Solution**: Multi-layered detection:
1. **Realtime refresh on access**: Every time an employee views their balance or creates a request, we refresh from HCM. Anniversary bonuses are picked up at next interaction.
2. **Batch reconciliation**: Every 6 hours, the full sync catches changes that no user interaction triggered.
3. **Staleness indicator**: The `isFresh` flag and `lastSyncedAt` timestamp in API responses let the UI show warnings.

### 8.4 Challenge: Batch Sync During In-Flight Requests

**Scenario**: A batch sync runs and finds that an employee's HCM used_days is 5, but our cache says used_days is 3 with pending_days of 2. Is this a discrepancy or an in-flight deduction?

**Solution**: The reconciliation engine **skips balances with in-flight requests** (status = `PENDING_HCM_SYNC`). For balances with `PENDING_APPROVAL` or `APPROVED` holds, it reconciles the **non-held portion** only:

```
If HCM entitled ≠ local entitled → update entitled (this is independent of holds)
If HCM used ≠ local used AND no in-flight deductions → update used
If HCM used ≠ local used AND in-flight deductions exist → flag for review
```

### 8.5 Challenge: Idempotency When HCM Doesn't Support It Natively

**Scenario**: We send a deduction, HCM times out, we retry. HCM doesn't have built-in idempotency.

**Solution**: Client-side idempotency guard in our HCM Integration Layer:

```
Table: hcm_sent_requests (in-memory or SQLite)
  - idempotency_key (PK)
  - operation (DEDUCTION | REVERSAL)
  - sent_at
  - response_status
  - response_body

Before sending to HCM:
  1. Check if idempotency_key exists in hcm_sent_requests
  2. If exists AND response was success → return cached response (skip HCM call)
  3. If exists AND response was failure → retry allowed
  4. If exists AND no response (timeout) → check HCM balance to determine if it went through
  5. If not exists → send to HCM, record in table
```

---

## 9. Alternatives Considered

### 9.1 Event-Driven Architecture (HCM Webhooks) vs. Polling/Batch

| Criterion | Event-Driven (Webhooks) | Polling / Batch (Chosen) |
|-----------|------------------------|--------------------------|
| **Latency** | Near-realtime | Up to sync interval (6 hours) |
| **Reliability** | Requires guaranteed delivery (missed events = silent drift) | Self-healing (each run captures full state) |
| **HCM dependency** | HCM must support webhooks — not specified in requirements | Uses documented batch endpoint |
| **Complexity** | Webhook endpoint, event ordering, dedup, replay | Simpler cron job + diffing |
| **Observability** | Must track event delivery, gaps | Sync run logs are self-contained |

**Decision**: Polling/Batch with Realtime point-reads.

**Rationale**: The problem statement does not indicate that HCM supports push notifications or webhooks. We only know about a realtime GET/POST API and a batch endpoint. Building on event-driven architecture would require HCM capabilities we cannot assume. The batch endpoint provides a reliable full-state snapshot, which is more robust against missed events than a webhook stream. If HCM adds webhook support in the future, it can be layered on as an additional sync trigger without rearchitecting.

### 9.2 Optimistic vs. Pessimistic Balance Locking

| Criterion | Optimistic (version check at write time) | Pessimistic / Hold pattern (Chosen) |
|-----------|------------------------------------------|-------------------------------------|
| **UX** | Employee doesn't know balance is spoken for until approval fails | Employee sees reduced available immediately |
| **Double-booking risk** | Higher (two requests can pass validation against same balance) | None (hold reserves balance) |
| **Complexity** | Simpler DB schema | Additional `pending_days` tracking |
| **Conflict resolution** | Must handle conflicts at approval time | Conflicts prevented at request-creation time |

**Decision**: Pessimistic (Hold/Release pattern).

**Rationale**: The assignment emphasizes **accurate balances** and **instant feedback**. Optimistic locking would allow an employee to see a balance of 10 days, submit two 6-day requests (both pass validation), and only discover the conflict when the manager approves the second one. This is a poor employee experience. The hold pattern prevents this by design — the second request would see only 4 available days and fail at creation time.

### 9.3 CQRS (Command Query Responsibility Segregation)

Separating the write model (requests, holds, deductions) from the read model (balance views).

**Considered and deferred.** CQRS adds value at scale when read and write patterns diverge significantly. For our scope (single microservice, SQLite), the complexity of maintaining separate read/write models and eventual consistency between them outweighs the benefit. The computed `available_days` field serves as a lightweight read optimization. If ExampleHR scales to thousands of concurrent users, CQRS can be introduced by projecting balance reads into a denormalized read store.

### 9.4 Saga Pattern vs. Synchronous HCM Calls

| Criterion | Saga (async orchestration) | Synchronous (Chosen, with async verify) |
|-----------|---------------------------|----------------------------------------|
| **Resilience** | Better: each step independently retryable | Adequate: retry logic + circuit breaker |
| **Complexity** | Saga coordinator, compensation logic, state tracking | Simpler: linear flow with error handling |
| **Debugging** | Harder: distributed state across saga steps | Easier: request status is single-row lookup |

**Decision**: Synchronous HCM calls with asynchronous post-verification.

**Rationale**: The request lifecycle is fundamentally sequential (create → approve → deduct → verify). A saga pattern is overkill for two-party communication (us + HCM). We get saga-like resilience through the state machine (each state is a checkpoint), the retry queue, and the reconciliation engine. If additional downstream systems are added (e.g., payroll, calendar sync), a saga pattern would become appropriate.

### 9.5 GraphQL vs. REST

| Criterion | GraphQL | REST (Chosen) |
|-----------|---------|---------------|
| **Flexibility** | Client-driven queries, avoids over-fetching | Fixed response shapes |
| **Learning curve** | Higher for team, requires schema management | Standard, widely understood |
| **Caching** | Harder (POST-based) | Native HTTP caching (GET) |
| **Error handling** | 200 with errors in body (confusing with HCM errors) | Standard HTTP status codes |

**Decision**: REST with well-structured endpoints.

**Rationale**: The microservice has a small, well-defined API surface (< 15 endpoints). REST's simplicity, standard HTTP caching, and clear error semantics via status codes are more appropriate than GraphQL's flexibility, which would add overhead for little benefit. The assignment specifies "REST (or GraphQL)" — REST aligns better with the synchronous request-response pattern and makes testing more straightforward.

---

## 10. Testing Strategy

### 10.1 Overview

Since this project follows **Agentic Development**, the test suite is the primary proof of correctness. We prioritize tests that validate defensive behaviors — the things that go wrong at 2 AM.

### 10.2 Test Pyramid

```
                    ┌──────────┐
                    │   E2E    │  3-5 critical happy-path flows
                    ├──────────┤
                 ┌──┤Integration├──┐  HCM mock server, full request lifecycle,
                 │  │  Tests    │  │  sync scenarios
                 │  ├──────────┤  │
              ┌──┤  │  Unit    │  ├──┐  Balance calculations, state machine,
              │  │  │  Tests   │  │  │  hold/release, validation
              │  │  └──────────┘  │  │
              └──┴────────────────┴──┘
```

### 10.3 Mock HCM Server

A **standalone mock HCM server** (deployed as part of the test infrastructure) that simulates:

| Behavior | Configuration |
|----------|--------------|
| Normal operation | Returns correct balances, processes deductions |
| Silent failure (F1) | Returns 200 but doesn't apply deduction |
| Timeout (F3) | Delays response beyond timeout threshold |
| Balance mutation (F4) | Independently changes balance mid-test (simulates anniversary) |
| Invalid 200 (F5) | Returns 200 for invalid dimension combinations |
| Intermittent errors | Fails N% of requests randomly |
| Idempotency testing | Tracks received idempotency keys, returns cached response on duplicate |

### 10.4 Critical Test Scenarios

| # | Category | Test | Validates |
|---|----------|------|-----------|
| T1 | Happy path | Create → Approve → HCM Confirm → Complete | Full lifecycle |
| T2 | Defensive | HCM returns 200 but balance unchanged → `HCM_VERIFICATION_FAILED` | Verify-After-Write |
| T3 | Defensive | HCM timeout on deduction → retry with same idempotency key → success | Idempotency |
| T4 | Defensive | HCM timeout → retry → HCM already processed first request → no double-deduction | Idempotency guard |
| T5 | Race condition | Two concurrent requests against same balance → only one succeeds | Hold/Release with atomic transactions |
| T6 | Reconciliation | HCM balance increases externally → batch sync detects and corrects | Batch reconciliation |
| T7 | Reconciliation | Batch sync runs with in-flight request → skips that balance | Sync-lock |
| T8 | Circuit breaker | HCM goes down → requests degrade gracefully → HCM recovers → queued deductions process | Circuit breaker |
| T9 | Edge case | Cancel a COMPLETED request → reversal sent to HCM | Reversal flow |
| T10 | Edge case | Request created when circuit is open (no HCM pre-check) → hold placed → circuit closes → normal flow resumes | Graceful degradation |

### 10.5 Coverage Goals

| Layer | Target | Rationale |
|-------|--------|-----------|
| Unit (Balance Manager, State Machine) | >90% | Core business logic, must be bulletproof |
| Integration (HCM Client, Reconciliation) | >80% | Failure modes are the primary risk |
| E2E (Full lifecycle) | Critical paths only | Validates wiring, not logic |

---

## 11. Glossary

| Term | Definition |
|------|-----------|
| **HCM** | Human Capital Management system (e.g., Workday, SAP). Source of truth for employment data. |
| **Balance** | A leave entitlement for a specific (employee, location, leave_type) combination. |
| **Hold** | A local reservation against a balance for a pending request. Not yet reflected in HCM. |
| **Verify-After-Write** | The practice of re-reading HCM state after a mutation to confirm it was applied. |
| **Reconciliation** | The batch process that compares local cached balances against HCM and corrects drift. |
| **Discrepancy** | A detected mismatch between local and HCM balance values. |
| **Idempotency Key** | A unique identifier sent with HCM mutations to prevent duplicate processing. |
| **Circuit Breaker** | A pattern that stops calling a failing service, allowing it to recover. |
| **Silent Failure** | When HCM returns success (HTTP 200) but does not actually perform the requested operation. |
| **Defense in Depth** | Layered validation strategy where no single layer is trusted to catch all errors. |

---

*End of TRD. Awaiting approval before proceeding to implementation.*
