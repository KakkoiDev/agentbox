# Default Apple Container backend

AgentBox now selects `apple-container` by default. It starts Apple's container service on demand, builds a Linux Pi image matching the installed Pi version if missing, and launches a disposable VM for each run. Install the signed Apple Container package first: https://github.com/apple/container/releases. Requires Apple Silicon and macOS 26+. No silent fallback: startup fails if VM support is unavailable. Explicitly choose `--backend native` for macOS-only tools, GitHub host-broker actions or hosted providers.

Examples:

```sh
agentbox -m ollama/YOUR_MODEL -p "Run the tests"
agentbox --allow-read ~/Documents/reference --allow ~/Code/another -p "Compare and update"
agentbox --net -p "Research online and install project dependencies"
agentbox --backend native -p "Build the macOS app"
```

The current directory is mounted at /workspace, extra folders at /grants/N, and mapping is included in the prompt. Read-only grants are mounted read-only. Only the requested project state, scoped relay folders and installed harness are mounted. No home directory, SSH agent, host GitHub token, Pi auth, host environment or container-control socket is passed through. --net explicitly enables the default Apple network; it can reach the LAN/host services and exfiltrate granted files, so use only for trusted tasks. Default mode uses --network none, no DNS and a file relay; the relay accepts only fixed local Ollama chat completion requests for the selected model. Native Ollama retains GPU acceleration. Configure `AGENTBOX_SWITCHBOARD_PORT=11435` or `"container":{"switchboardPort":11435}` to route through a running Switchboard gateway; no fallback if configured gateway fails. Keep Ollama cloud disabled. No privileged guest caps. CPU/memory default 2 cores/2 GiB; configure e.g. `"container":{"cpus":2,"memory":"4G"}`. Only sessions persist per workspace. Pi config and guest home are recreated on every VM start; host never writes to guest-writable persistent state. The stay-inside extension also permits explicitly granted guest roots. Guest traces are imported on exit and marked as untrusted diagnostic records, not independent proof of correctness. Relay request/response staging stays local under `$AGENTBOX_HOME/container-runs` and must be managed as sensitive data; it may contain raw prompts and model output even when trace mode is off. The relay has request and response size, count and time limits; writable host mounts still do not have a hard disk quota.

This is the first VM backend: macOS-specific extensions/tools, host paths in CLI options outside grants, private GitHub broker and external extensions need native backend; direct Mini Pi calls and AgentBench's current macOS evaluation path are not automatically migrated. An evolutionary evaluation must use a disposable research workspace, not mount production directories. The runner image is locally built, not an independently signed reproducible image. Actual boot, VM isolation and model integration must be tested on the Mac. The Linux CI tests exercise planning, grants and the file relay; they do not prove Apple Container runtime behavior.
