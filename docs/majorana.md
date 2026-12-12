# Majorana-1 with Agentbox

Majorana uses a separate local llama.cpp-mach Metal server, with the BF16 mainline
DSpark drafter. It is available to Agentbox's **native** backend. The VM backend
currently supports Ollama only; select native explicitly.

## Install the runtime

Use llama.cpp-mach commit `2741863d866bed0ed081e9b2e770527904778c00` with
[the Inkling adapter patch](majorana/inkling-thinking-off.patch). Apply from the
llama.cpp-mach source root, then build the Metal Release `llama-server` and
`test-chat` targets with CMake. Run `test-chat` from that source root.
The patch preserves thinking-enabled behavior and explicit continuations,
honors thinking-off for ordinary text, and constrains the whole automatic tool
turn. An unpatched server can waste time thinking despite effort `none`, or
expose reasoning/protocol markers after a tool result.

Default local file locations:

```text
~/Code/llama.cpp-mach/build/bin/llama-server
~/Models/majorana-1/Majorana-1.gguf
~/Models/majorana-1/dspark-Inkling-2-Mini-BF16-mainline.gguf
```

The [Majorana checkpoint](https://huggingface.co/SyzygyResearch/Majorana-1-GGUF)
and [drafter format notes](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF/blob/main/dspark/README.md)
identify the model files. The tested BF16 mainline draft has SHA-256
`dba3d73cd7cb342460e0c12f3d46f29eb4641ad13b87526b8f262a5fa2cd157b`
and is 749,371,936 bytes. Setup validates local file paths and does not download,
build, patch or verify compatibility of the runtime automatically.

## Start

```sh
agentbox majorana setup
agentbox majorana serve
```

Keep that terminal running. In a project folder in another terminal:

```sh
agentbox --backend native -m majorana/majorana-1-fast
```

Setup preserves other providers and your default model. It writes the server
profile to `$AGENTBOX_HOME/majorana.json` and the model registration to
`$AGENTBOX_HOME/pi/models.json`; the default state root is
`~/.local/share/agentbox`. The provider is named `majorana`; rerunning setup
updates its fast model. `serve` runs in the foreground, listens only on
127.0.0.1:18990 by default, and stops on Ctrl-C. It loads weights once and can
serve multiple Agentbox processes. Do not start a second copy on the same port.

Override file locations, context per request, slots or port with setup:

```sh
agentbox majorana setup --parallel 2 --context 32768
agentbox majorana serve
```

Stop the existing server before changing setup, restart it, then start fresh
Agentbox sessions so advertised and actual context agree. `--context` accepts
4096–32768 per request, `--parallel` 1 or 2. The total server context is their
product; two 32K slots use `-c 65536 --parallel 2`, while each Agentbox session
advertises 32768. Setup also accepts `--server`, `--model`, `--draft`, `--port`.
Shell-quote paths containing spaces.

The fast profile explicitly disables thinking, uses four CPU threads, flash
attention, GPU offload and probabilistic DSpark with seven draft tokens. It does
not modify model weights. This profile prioritizes latency; its small coding
check does not establish quality on difficult or long-running tasks.

## Measurements and limits

On the tested Apple M6, an 8K direct-API three-function coding prompt averaged
22.99 generated tokens/s and 18.33 seconds with DSpark7, versus 16.57 tokens/s
and 25.71 seconds without drafting. Three runs each passed 20 checks. The later
automatic-tool grammar repair is a separate validation change; these timing
numbers are from the earlier adapter build, without tools in those requests.

Initial 32K-per-request short-prompt checks measured sampled peak resident memory
of 7.85 GiB with one slot and 9.46 GiB with two. Two requests occupied both slots
simultaneously, averaging about 11.8 generated tokens/s each, versus 21.3 for a
single request in that smoke. These are individual smoke runs, not a repeated
throughput campaign or a guaranteed memory ceiling. macOS's charged physical
footprint excludes much of the mapped model memory: do not quote that smaller
number as total model RAM. Do not add GPU buffers to RSS on unified memory.

Two requests with 30,064 prompt tokens each completed in the two-slot server.
Sampled peak RSS was **10.76 GiB**; prompt processing was largely sequential and
the slower request took about 850 seconds. A larger context can fit while still
being unsuitable for interactive latency. This is an observed peak, not a hard
maximum.

A separate repeated API test kept both models loaded and ran two Majorana and
two Liquid LFM2.5-8B-A1B requests simultaneously, reserving 32K per request.
On this 32 GiB Mac, peak summed resident memory was **15.18 GiB**. Over three
batches, Majorana averaged **9.78 generated tokens/s per request**, Liquid
**49.36**, and the four-request batch took **12.86 seconds**. All 24 responses
across the two-model-alone and mixed configurations passed five Fibonacci
checks each. This is one small prompt, not a four-agent coding-quality campaign.
Liquid's generation counts include reasoning. With a 192-token limit it spent
the budget reasoning and failed to return code; the repeated 1,536-token campaign
completed. Its installed template did not honor `think:false` as a hard ban.

The installed Majorana Agentbox also passed a real read/write/verify file task.
The temporary-workspace sandbox regression discovered during that check is
covered by native macOS tests. These results establish model access and a small
tool workflow, not broad coding reliability.

Account for the OS, agent processes and other applications when planning capacity.
Neither model file size nor a sampled peak is a guaranteed RAM ceiling. Liquid's
full-context memory was not measured in the mixed test. Parallel slots share
model weights, but reserve separate context and compete for compute.

For two Liquid slots without changing an existing Ollama service, start a
separate server in another terminal:

```sh
OLLAMA_HOST=127.0.0.1:11436 OLLAMA_NUM_PARALLEL=2 ollama serve
```

Point a parent session and its delegates to it:

```sh
OLLAMA_HOST_URL=http://127.0.0.1:11436 agentbox --backend native --delegate -m majorana/majorana-1-fast
```

That server uses existing local model files. A model's configured context still
applies: the tested API requests explicitly used 32K, while the installed
`lfm2.5:8b-a1b-card` tag advertises 64K. Do not infer that every native-agent
configuration has the same memory use as the 32K API test.
