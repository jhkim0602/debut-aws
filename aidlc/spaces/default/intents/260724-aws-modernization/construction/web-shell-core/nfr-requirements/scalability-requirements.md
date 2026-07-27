# Scalability Requirements — web-shell-core

## Upstream Coverage
Consumes: requirements.md §NFR-PERF, §NFR-REL; functional-design artifacts for web-shell-core

## Applicability

This unit is a **ui** kind. Per produces_kinds configuration, scalability-requirements applies to service kinds only. This artifact is a required stub to satisfy the engine coverage ledger; scalability concerns for the UI layer are addressed in NFR Design (CDN, edge caching, Next.js static generation).

## Scalability Approach (UI Layer)

| Concern | Approach | Rationale |
|---------|----------|-----------|
| Client-side scale | Stateless Next.js; users connect independently | No server-side session state |
| Bundle size | Code-split by route; < 200KB per initial chunk | Limits parse/execute time at scale |
| CDN scale | CloudFront serves static assets globally | Origin load independent of user count |
| API fan-out | Client requests go to platform-api; no UI-layer fan-out | UI is not a scale bottleneck |

## Notes

Horizontal / vertical / data-partitioning scalability patterns apply to the platform-api and service units. The UI shell is stateless and scales through CDN distribution — not through service instance replication.
