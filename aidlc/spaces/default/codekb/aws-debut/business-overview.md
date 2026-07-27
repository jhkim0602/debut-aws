# AWS Debut Business Overview

## Evidence Status and Scope

- **OBSERVED**: This document describes static repository evidence at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: Builds, tests, deployed behavior, external-provider behavior, environment configuration, data correctness, and user-visible runtime behavior were not exercised during this scan.
- **Protected product contract**: The 62 statically discovered non-API `page.tsx` routes and their approved UI/UX and intended feature behavior remain change-protected until a runtime baseline is captured and approved.
- **Data constraint**: Only synthetic data may be used for development, verification, migration rehearsal, or demonstrations. Actual personal data, resumes, interview audio, transcripts, email, or chat data are outside the approved scope.
- **Platform constraint**: EKS, Kubernetes resources, Helm, cluster add-ons, and Kubernetes-specific delivery pipelines are excluded from this modernization intent.
- **Interpretation rule**: Existing code is evidence of the current implementation, not proof of intended behavior or acceptable quality.

## Business Domain

**OBSERVED**: AWS Debut is a career-development and collaborative-work product composed of four independently configured workloads:

| Domain capability | Repository evidence | Current role |
|---|---|---|
| Career identity and profile | `web` career, user, and `my` modules | Profiles, career records, personalized views |
| Resume and portfolio | `web` resume and career-portfolio modules; FastAPI portfolio routes | Resume normalization, portfolio analysis, presentation |
| Job discovery and application support | `web` job-posting and career modules | Job information and career workflow support |
| AI interview practice | `web` interview UI/BFF plus `ai-interview` | Job/resume parsing, interview sessions, chat, voice, analysis, reports |
| Community and squads | `web` community, posts, comments, squads | Social content and team participation |
| Collaborative workspace | `web` workspace UI/BFF plus `workspace-server` | Real-time presence, voice state, chat, boards, and Yjs documents |
| Technology content and events | `crawler` plus `web` tech-blog views | RSS/web ingestion of technology blogs and developer events |
| Notifications | `web` notification modules | User-facing activity notifications |

**UNVERIFIED**: The actual completeness, correctness, and current availability of these capabilities in deployed environments require runtime testing.

## Primary Actors and Value Flows

| Actor | Intended value evidenced by code | Verification status |
|---|---|---|
| Career learner or job seeker | Manage profile/resume/portfolio, discover jobs, practice interviews, review reports | **OBSERVED** in routes and modules; end-to-end behavior **UNVERIFIED** |
| Community participant | Read and create posts/comments, participate in squads | **OBSERVED** in API and component groups; authorization and behavior **UNVERIFIED** |
| Workspace participant | Collaborate through presence, chat, voice state, boards, and shared documents | **OBSERVED** in browser/server protocols; membership enforcement and persistence **UNVERIFIED** |
| Content consumer | Browse ingested technology content and events | **OBSERVED** in crawler and UI modules; freshness and scheduling **UNVERIFIED** |
| Administrator or operator | Inspect interview health/session details and provider diagnostics | **OBSERVED** in FastAPI admin endpoints; intended exposure and access control **UNVERIFIED** |

## Current Product Surface

- **OBSERVED**: `web` contains exactly 62 non-API `page.tsx` files.
- **OBSERVED**: The approved route contract maps these pages one-to-one as `R001` through `R062`; route aggregation or wildcard-only coverage is insufficient.
- **OBSERVED**: `web` combines the product UI, browser-facing server rendering, API routes, authentication integration, database access, and external-provider adapters.
- **OBSERVED**: `ai-interview` implements interview and portfolio workflows over HTTP and one voice WebSocket.
- **OBSERVED**: `workspace-server` implements Socket.IO events and Yjs synchronization/persistence bridging.
- **OBSERVED**: `crawler` exposes manual Python command-line ingestion flows; no committed scheduler was found.
- **UNVERIFIED**: Buildability, route accessibility, redirects, required session state, responsive breakpoints, loading/empty/error states, and external dependencies remain to be captured.

## Modernization Classification Inputs

These are reversible discovery inputs, not final deletion or replacement decisions.

| Classification | Evidence-backed input | Guardrail |
|---|---|---|
| **Retain** | Approved 62-page UI/UX contract, intended user journeys, domain data meaning, and externally visible behavior that passes the baseline | Retain behavior, not necessarily its current implementation |
| **Refactor** | Oversized modules, distributed auth/validation/error handling, mixed persistence access, schema drift, ignored build checks, and missing operational boundaries | Refactor only behind visual, contract, data, and end-to-end baselines |
| **Replace** | Spoofable identity propagation, unauthenticated privileged surfaces, permissive real-time identity/room handling, and fragile shared-secret patterns | Replacement requires a designed contract, migration, rollback, and approval |
| **Removal candidate** | Endpoints returning 410/501, parser-test UI, workspace mock auth, unconsumed board gateway, and deprecated shims | Confirm consumers and intended behavior before any removal |

## Baseline Required Before Product Changes

1. Build and test all four workloads and record pass/fail/skip counts without changing source.
2. Capture every one of the 62 pages at approved desktop, tablet, and mobile viewports, including loading, empty, error, auth/permission, and real-time disconnect/reconnect states where applicable.
3. Exercise representative browser, HTTP, WebSocket, Socket.IO, and Yjs flows using synthetic fixtures only.
4. Verify deployed domains, routing, environment boundaries, provider configuration, and authorization assumptions.
5. Compare the live synthetic-data database, RLS policies, functions, buckets, and indexes to Prisma and SQL migration evidence.
6. Obtain human approval of the baseline before modernization changes begin.
