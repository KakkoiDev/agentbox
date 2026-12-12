# Interactive VM exits after thirty minutes

## Observed cause

The reported run completed its final agent turn at 10:50:50 UTC, then emitted
`session_shutdown` at 10:55:26, about 1,799 seconds after guest startup. The host
reported a zero container exit status. The launcher unconditionally scheduled a
stop at `Date.now() + 1800000`, including interactive sessions waiting for input.
This explains this run's abrupt exit; it is not evidence that the model crashed.

The launcher then reported uncertain cleanup because `container delete` failed
after `container run --rm` had already removed the VM. A successful container
inventory confirmed that the reported VM was absent. An unrelated newer session
was running and was left alone.

There was a second independent limit: the inference relay stopped scanning after
120 requests, leaving later requests unanswered until the session deadline.

## Repair

- Interactive terminal sessions have no implicit session deadline or cumulative
  request/response allowance. Inference requests retain their timeout, token cap,
  and per-response byte limit. Network and filesystem isolation are unchanged.
- Headless, print, and protocol-mode runs retain default session allowances.
  Explicit Unix-second deadlines are honored in either mode, including values
  beyond thirty minutes. Invalid and expired deadlines fail before VM setup.
- Timers handle infinite and long session lifetimes without Node's timer overflow.
- Expiry emits a clear diagnostic, records the reason, and returns status 124.
- Allowance exhaustion returns a terminal error for subsequent requests rather
  than abandoning the relay queue.
- Cleanup confirms deletion or absence via a valid inventory before removing
  private staging. Uncertain cleanup retains staging for inspection.

The lifecycle helpers live in `lib/container-lifecycle.mjs`; the host launcher and
relay consume the same session policy. No image rebuild is required: these are
host-side changes. Already-running host processes retain their loaded code;
restart and use `agentbox -c` to resume a saved session with the fix.

## Validation

In an isolated copy of the repository:

- `node --test test/container-lifecycle.test.mjs test/apple-container.test.mjs`:
  21 passed.
- Full `npm test`, with the installed Go compiler on PATH and Unix-socket access:
  288 passed, zero failures or skips.

The launcher regression uses fake external CLI commands and a fake local model
lookup, exercising actual launcher policy, timers, exit reporting, and stage
cleanup without stopping real VMs. Relay tests cover finite inference deadlines
inside an unlimited session and terminal errors after request exhaustion. Clock
tests cover the thirty-minute policy and Node's maximum timer delay without a
thirty-minute wait. A live long-duration session was not used as a test.
