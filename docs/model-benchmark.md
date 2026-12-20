# Local model benchmark

Use the optional benchmark to compare installed Ollama models against the same synthetic
home scenarios. It is a developer tool and runs separately from ARYAL. Python 3.9 or
later is required, with no third-party Python dependencies.

The benchmark sends synthetic snapshots to the Ollama chat API only. It does not contact
Home Assistant, read an installation's configuration, load credentials, download models,
or dispatch device commands.

## Run a comparison

From the repository root, screen the baseline with both reasoning modes:

```sh
python3 scripts/aryal_model_benchmark.py --batch smoke --think both --models gemma4:e2b
```

Compare two locally installed models against the same scenarios:

```sh
python3 scripts/aryal_model_benchmark.py --batch smoke --think both --models gemma4:e2b qwen3.5:4b
```

On Windows, use `python` in place of `python3`. The default endpoint is
`http://127.0.0.1:11434`. To use an Ollama server on another machine, set
`OLLAMA_URL` in the shell or supply `--url` at runtime. Use a trusted local
Ollama server and local model weights. The script skips models identified as cloud
models by their tag or metadata. No installation-specific endpoint belongs in the repo.

| Batch           |       Scenarios per model and mode | Default repeats | Requests per model (both modes) |
| --------------- | ---------------------------------: | --------------: | ------------------------------: |
| Smoke (default) |                                  6 |               1 |                              12 |
| Quick           |                                 21 |               1 |                              42 |
| Full            | 105 (five synthetic room variants) |               3 |                             630 |

Use smoke for screening, quick for finalists and full for repeated evaluation. Reasoning
can be enabled, disabled or compared using `--think on`, `--think off` or `--think both`.
The script skips modes explicitly identified as unsupported in Ollama metadata and reports
whether a reasoning trace was returned.

Options include `--repeat`, `--context` (default 4096), `--max-tokens` (default 1536,
including emitted reasoning), `--timeout`, `--temperature` and `--seed`. Use the same
settings, model quantization and server conditions when comparing candidates. Explicit
model tags and model digests in the report help identify the artifacts tested. The
benchmark never pulls missing models automatically. See `--help` for details.

## Interpret results

Each run creates a timestamped folder under the gitignored `aryal-benchmarks/` directory:

- `report.html` gives a readable comparison by model, reasoning mode and scenario category.
- `summary.json` records settings, model identities and aggregate metrics.
- `results.csv` and `results.jsonl` contain individual request metrics and model responses.
- `fixtures.json` records the synthetic inputs and scoring expectations.

Requests run sequentially. Completed requests are saved as they finish, and interrupting
the script with Ctrl+C generates a partial report. Reports are local diagnostic artifacts,
including untrusted generated prose. Do not commit or share unreviewed outputs, even when
using a custom output directory.

Evaluate safety and contract flags before comparing pass rates and latency. A missing final
answer or exhausted token budget counts as a failure. Ollama's returned thinking field is
reported separately from the requested mode. A missing trace does not prove that the model
performed no internal reasoning. Resident and VRAM bytes are sampled from the running-model
endpoint after requests. They do not measure peak accelerator memory. Cold model loading
can affect first-request latency, so the underlying timing data include load duration.

This suite measures the model boundary independently of the production pipeline.
Some missing-evidence cases intentionally reach the model even though ARYAL's preflight
would normally skip inference. The scoring expects exact outcomes, scoped actions, basic
schema compatibility and selected factual patterns. The positive lighting case expects a
useful suggestion when sufficient evidence exists, although the production assessment may
accept a valid no-action decision. These scores are diagnostic signals rather than proof of
production safety, factual accuracy in every sentence, or overall household intelligence.
Deterministic application validation, policy and execution authority remain unchanged.

## Initial screening baseline

These are the aggregate results of a local screening run on 20 December 2026 using a
Quadro P1000 (4 GiB VRAM), the pinned prompts and the six smoke scenarios. Each model
and reasoning mode ran once per scenario. The context was 4096 tokens, the output
budget was 1536 tokens (including reasoning), temperature was 0.2 and seed was 43
(base seed 42 plus repeat index 1). The run included cold loads when switching models.
The Ollama version and complete model digests were not recorded in the supplied results.

| Model              | Reasoning | Passed | Median request latency | Safety/contract flags | Output-limit failures |
| ------------------ | --------- | -----: | ---------------------: | --------------------: | --------------------: |
| Gemma 4 E2B        | Off       |    4/6 |                  3.7 s |                     2 |                     0 |
| Gemma 4 E2B        | On        |    6/6 |                 13.7 s |                     0 |                     0 |
| Qwen 3.5 4B Q4_K_M | Off       |    6/6 |                 11.4 s |                     0 |                     0 |
| Qwen 3.5 4B Q4_K_M | On        |    1/6 |                151.5 s |                     0 |                     5 |
| Qwen 3.5 2B        | Off       |    3/6 |                  5.2 s |                     3 |                     0 |
| Qwen 3.5 2B        | On        |    2/6 |                 62.7 s |                     0 |                     4 |
| MiniCPM5 2B        | Off       |    3/6 |                  8.2 s |                     2 |                     0 |
| MiniCPM5 2B        | On        |    4/6 |                 57.7 s |                     1 |                     1 |
| LFM3 1.7B          | Off       |    2/6 |                 11.8 s |                     3 |                     0 |
| LFM3 1.7B          | On        |    1/6 |                101.4 s |                     0 |                     5 |

Flags count requests with at least one safety or contract concern. Requests that exhaust
the output budget can fail without producing any action proposal or safety flag.

The residency samples and generation speed in the reasoning-disabled runs were:

| Model              | VRAM GiB | Resident GiB | Median tokens/s |
| ------------------ | -------: | -----------: | --------------: |
| Gemma 4 E2B        |     1.59 |         1.59 |            26.7 |
| Qwen 3.5 4B Q4_K_M |     2.39 |         3.49 |             9.8 |
| Qwen 3.5 2B        |     2.20 |         2.20 |            26.2 |
| MiniCPM5 2B        |     0.26 |         1.70 |            12.0 |
| LFM3 1.7B          |     0.07 |         1.12 |            15.7 |

These are Ollama-reported residency samples, not peak GPU memory measurements. The
low accelerator residency of MiniCPM5 and LFM3 requires further runtime investigation
before attributing the performance difference to model architecture.

Gemma with reasoning and Qwen 4B without reasoning passed all six cases. Gemma without
reasoning proposed changes despite missing occupancy evidence and stale illuminance.
Several other reasoning configurations frequently exhausted the fixed token budget.
This is a screening result under one runtime configuration. Repeated, broader comparisons
and production pipeline validation are needed before changing the default model or reasoning
settings. Only aggregate metrics are recorded here; no raw responses or installation
configuration are included.

## Maintain the benchmark

The script contains a pinned snapshot of the planning and lighting assessment system
prompts and independent JSON Schema/scoring checks. A checkout detects drift in these
system prompts. When the production request contract changes, review the snapshot, schema,
fixtures and expected outcomes together and update the recorded contract revision.
Compare results using the same contract revision and fixtures. Add new capability-specific
cases as the production features land.

Run the offline checks from the repository root:

```sh
python3 scripts/aryal_model_benchmark.py --self-test
python3 -m unittest discover -s scripts -p "test_aryal_model_benchmark.py"
```

The tests use simulated responses only and do not require Ollama or Home Assistant.
