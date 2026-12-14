# Routine checkpoints incorrectly exhausted recovery

The user reported another normal incomplete stop after `f0c164f`: “Worker recovery exhausted after 3 attempts ... Last failure: boundary”. This was a defect in the new recovery policy, not proof of three failed implementations or a backend crash.

## Evidence and cause

The retained launcher trace for Nav run `118dde2c-cb42-49ce-a1fc-88df0e16538b` contains two unchanged-source keys. For the first it records a resume-after-exhausted-source checkpoint, then two six-call boundaries. For the second it records a completed-action boundary after an edit, then two six-call boundaries. Neither key contains an actual failed-worker receipt. Each incorrectly reached attempts=3.

Pi traces show repeated batches of source reads, one edit between these keys and a task-check call. Automatically discarding the reading history every six tool results made repeated inspection more likely. Calling these routine transitions failures caused the reported premature stop. The existing tiny red/green and malformed-reply tests did not exercise a longer valid episode; 383 passing tests did not cover this policy interaction.

## Correction

- Separate routine `resume`/`boundary` checkpoints from failures. Only edit mismatch, actual tool loops/blocks, no-action and output-limit recoveries spend the three-failure allowance. Routine checkpoints cannot clear or overwrite the last actual failure.
- Remove periodic six-tool context resets. Retain the useful current episode until a genuine failure or completed edit/check/specification transition.
- Count completed ordinary tool results on the host. After 24 results without an artifact change, close further inspection and keep scoped editing and applicable check recovery reachable. This distinct counter survives checkpoint/session replacement and resets only on an actual changed artifact; it does not claim that every changed byte is semantic progress.
- Correct source-access guidance when that limit is reached. New chunks and rereads are both subject to it; refreshing a checkpoint cannot reopen them.
- Migrate version-1 mixed counters only from complete trace receipt sequences. Preserve original receipts under `legacy`; retain real failed attempts. If history is missing or mismatched, refuse migration. Do not change user files, task specifications, baseline or verification evidence.

The migration command defaults to a dry run:

```sh
node tools/migrate-worker-recoveries.mjs STATE_FILE LAUNCHER_TRACE
# Stop the owning host before applying; then add --apply.
```

The exact historical resume message is recognized only for migration of the old mislabeled `blocked` event. New events use typed `resume`; arbitrary blocker wording cannot turn a real failure into a free checkpoint.

## Verification

Regression tests cover many routine checkpoints interleaved with real failed attempts and a real workflow restart; failure limits remain intact. Migration requires complete matching receipts, retains actual failures and is idempotent. A persistent no-progress counter closes inspection across restarts and clears on a real edit while retaining checkDue.

A real Pi SDK regression starts with exhausted discovery/snapshot allowances, performs red and an edit, then 18 varied source reads and green. It completes with three routine checkpoints, zero failed retries and no six-read resets. Existing malformed JSON/native escape cases still stop normally without unsafe writes. This is deterministic SDK/host coverage, not a claim of autonomous Nav completion.

The supervisor is paused during maintenance to prevent overlapping state writes. The stopped Nav host must exit before the verified receipt migration and runtime replacement. All migrated state and installed code receive private backups. Nav feature implementation and acceptance tests remain the local agent's work.

Deployment validation: all 387 tests passed, zero skipped. The actual Nav migration matched all six original launcher receipts: each old attempts=3 became failures=0/checkpoints=3, with full legacy receipts retained. A deep comparison confirmed every non-recovery state field stayed unchanged. Runtime files were installed with byte checks and private backups; the custom launcher was preserved. This corrects the reported stop and does not mark Nav complete.
