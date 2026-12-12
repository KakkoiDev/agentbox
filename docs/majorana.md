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

Fuller-context memory and final Agentbox integration results belong in the
experiment follow-up report. Account for the OS and other applications when
planning capacity; neither model file size nor a short request's RSS is a hard
maximum. Parallel slots share model weights, but reserve separate context and
compete for compute, so two sessions need more memory and each gets slower.
