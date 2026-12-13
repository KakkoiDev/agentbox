# Flint default: GPU memory failure and recovery

## Failure

Selecting `ollama/flint-1.1:40b-ud-q3_k_xl` as the local default without a live startup check was a mistake. Its configured context was 131,072 tokens. Agentbox received HTTP 500 `Compute error` three times before stopping.

The Ollama server log identified the underlying failure during model warmup:

```text
error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)
backend is in error state from previous command buffer failure - recreate backend to recover
```

The runner reported about 17,368 MiB of Metal weights, a 3,584 MiB KV cache, and a 52.5 MiB SWA cache before warmup. These are component allocations, not a measured maximum RAM footprint. An idle Majorana server was also running. Repeated requests to the failed runner returned quickly with the same error; retries did not repair it.

## Recovery applied locally

1. Unloaded the failed Flint runner using Ollama's model-specific `keep_alive: 0` request. The shared Ollama server was left running.
2. Stopped the identified idle Majorana server to release memory. Explicit Majorana startup remains available.
3. Created a separate Flint alias using the existing weights and template, with a 32,768-token context and batch size 128:

```text
FROM flint-1.1:40b-ud-q3_k_xl
PARAMETER num_ctx 32768
PARAMETER num_batch 128
```

Save that as a Modelfile and run:

```sh
ollama create flint-1.1:40b-ud-q3_k_xl-agentbox-c32k -f Modelfile
```

4. Saved `ollama/flint-1.1:40b-ud-q3_k_xl-agentbox-c32k` as the user's Agentbox default after live verification. Automatic delegation stays disabled. Other preferences were preserved, with a private configuration backup.

This is a local runtime/configuration repair; it does not change the project's global model defaults.

## Verification and limits

- Two direct Ollama chat requests completed successfully: approximately 6.09 seconds including the first load, then 0.61 seconds. Both returned `READY`.
- Real Agentbox runs with thinking `off` and `high` each called bash with `printf READY`, received the actual `READY` tool result, and finished with a final response. No compute error occurred.
- High-thinking trace: `4242d9c8-583f-4108-a92a-d5c30d76a541`; private traces remain on the host. The registered model context is 32,768.
- Planning and delegation were disabled for these focused runtime tests. They do not establish coding quality, full-context stability, sustained throughput, parallel capacity, or maximum RAM usage.
- Both context reduction and stopping idle Majorana preceded the successful tests. This experiment does not isolate their individual contributions or prove 128K cannot work under different memory conditions.

Start a fresh session with the saved default, or override an existing session's retained model explicitly:

```sh
agentbox -c -m ollama/flint-1.1:40b-ud-q3_k_xl-agentbox-c32k --net
```

## Prevention

Before changing a local default, inspect its actual runtime context and competing resident models, then run both a cold generation and a complete tool-call round trip using the intended thinking setting. Save the default only after those pass. A small response alone does not exercise tool formatting or the second provider request after a tool result.

For generic HTTP 500 errors, correlate timestamps with backend logs before retrying. Distinguish allocation failures from malformed requests and harness failures. A backend explicitly reporting a poisoned GPU state needs model-specific unload/reload, rather than repeated identical requests. Avoid restarting shared services or terminating unrelated sessions.

Record failed settings, successful settings, concurrent workloads, and test scope. Report measured memory separately from configured context and component allocations. Do not present a startup smoke test as a coding benchmark or a hard memory guarantee.
