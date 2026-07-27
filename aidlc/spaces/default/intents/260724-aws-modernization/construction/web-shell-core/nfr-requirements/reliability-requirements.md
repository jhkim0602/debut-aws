# Reliability Requirements — web-shell-core

## Upstream Coverage
Consumes: requirements.md §NFR-REL, §NFR-MNT; functional-design artifacts for web-shell-core

## Applicability

This unit is a **ui** kind. Per produces_kinds configuration, reliability-requirements applies to service kinds only. This artifact is a required stub to satisfy the engine coverage ledger; reliability concerns for the UI layer are addressed in NFR Design.

## Reliability Approach (UI Layer)

| Requirement | Value | Notes |
|-------------|-------|-------|
| Static asset availability | 99.9% monthly | Served via CloudFront; origin failures → cached version |
| Error boundary coverage | 100% route-level | React error boundaries catch JS runtime failures |
| API failure UX | Graceful degradation with user-visible error state | No silent failures; loading/error states required |
| Offline behavior | Service Worker caches shell; data pages show stale-while-revalidate | Reduces hard failures for intermittent connectivity |
| Health check | N/A (static shell) | Platform-api health check covers the data tier |

## Circuit Breaker / Retry Notes

Circuit breaker and retry patterns apply at the API client layer (SWR / React Query) — not to the UI rendering layer. See platform-core reliability-requirements for API-tier circuit breaker settings.
