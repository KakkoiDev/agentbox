# Broker authorization and relay retention fixes

The native GitHub broker now checks the repository root against read-write
grants, not just the requested working subfolder. A grant for a subfolder does
not implicitly authorize operations on its parent repository.

Before a push, the broker reads all effective origin push URLs. It requires one
destination resolving to the approved GitHub repository, catching separate
`pushurl` values and `pushInsteadOf` rewrites. Existing default-branch and
no-force protections remain in place. Like other local Git operations, this
assumes repository configuration is not modified concurrently during the
operation; the broker is not a general sandbox for hostile Git configuration or
hooks.

For merges, head SHA and check results come from a single GitHub PR snapshot.
Both CheckRun and legacy StatusContext outcomes are handled; missing, unknown,
failed, and pending results cannot authorize a merge. The merge command includes
`--match-head-commit`, so GitHub refuses if a different commit becomes the head
after the snapshot was read. Tests simulate that race without real merges; a
read-only query against an existing Agentbox PR confirmed the CLI snapshot shape.

The VM guest acknowledges a response only after streaming closes its file
descriptor. The host then removes its relay files; prompt files are removed as
soon as inference finishes. Lost acknowledgements have bounded retention: at most
eight completed responses and five minutes per response. Active inference files
are excluded from eviction. Late acknowledgements for evicted responses are
also removed. The response mount remains read-only to the guest, and deletion
uses only validated request IDs and fixed suffixes. Saved Pi sessions and
private research traces are not relay cache files and retain their existing
lifetimes. Guest request waits remain bounded even in unlimited sessions.

Validation on an isolated checkout of main: full `npm test` passed 240 tests,
with no failures or skips. Coverage includes a real local Git push-URL redirect
fixture, subfolder grants, changed PR heads, check outcomes, relay consumption
acknowledgements, lost/late acknowledgements, retention expiry, and the earlier
session-lifetime regressions. Local fake-CLI tests do not establish live GitHub
merge behavior. The CI workflow now includes these regression files.
