# Functional Design — Stage Memory

## Interpretations

- 2026-07-27T10:30:00Z — gate: false on first per-unit iteration (data-contracts); treated as "build artifacts now, gate comes after all units complete". Stage protocol §per-unit confirms: when gate is false on a per-unit directive, write unit artifacts and re-run `next` without reporting approved.
- 2026-07-27T10:30:00Z — Walking Skeleton scope for data-contracts means only users + user_profiles tables. All other schema files exist in codebase but are excluded from Bolt 01 functional design scope per delivery-plan.md §4.

## Deviations

- None for data-contracts unit.

## Tradeoffs

- 2026-07-27T10:30:00Z — Chose to document all 13 existing schema files as "outside Bolt 01 scope" explicitly rather than silently omitting them, to make the boundary visible to the reviewer and next stages.
- 2026-07-27T10:30:00Z — JSONB validation bounds (skills max 50 items, social_links max 20 pairs) derived from common practice for profile data; not explicitly stated in requirements.md. Flagged as open question.

## Open Questions

- 2026-07-27T10:30:00Z — Are the JSONB bounds (skills: max 50, social_links: max 20) correct per product intent? Requirements.md §FR-IAM does not specify these. Should be confirmed before NFR Requirements stage.
- 2026-07-27T10:30:00Z — Should `updated_at` be managed by a DB trigger (reliable) or application code (current design)? Application-managed means a missed SET is a silent defect. A trigger would guarantee consistency but is DDL-only (no runtime code). Deferred to NFR Design consideration.
