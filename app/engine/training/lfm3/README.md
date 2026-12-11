# Integra LFM3-1.7B fine-tuning pilot

Prepared 28 October 2026. **No trained adapter has been produced yet.** Chutes accepted a temporary
update to the existing private deployment with new-fee acceptance disabled, but
rejected job creation with HTTP 429:

```text
Daily job quota exceeded: chute_job_count=0 total_job_count=0
of job_quota=0 and total_quota=0
```

The original Qwen source/configuration was restored and its disabled state
confirmed. Account balance remained $4.57. No GPU job ID was issued and no
adapter weights were produced in that attempt.

That error applies to the separate Jobs API. `remote_cord.py` now supplies a
bounded normal GPU function endpoint on the same identity and published image.
A live health call confirmed CUDA, Torch 2.13.0+cu130, Transformers 5.17.0 and
Python 3.12.3. A live training-function invocation and verified artifact download
also worked. That attempt failed before model loading because `ensurepip`
segfaulted while creating a venv in the published TEE image. Bootstrap now keeps
the image executable, resolves required wheels against its installed Torch,
and installs additions into a separate `PYTHONPATH` directory. The corrected
attempt timed out after 600 seconds waiting for a GPU. No optimizer steps have
completed yet. The original source was restored byte-for-byte, the deployment
is disabled/cold with zero instances, and the balance is $4.54 (down $0.03 from
the initial $4.57). No new deployment fee was accepted. See `remote-status.json`.

The live failure artifacts are in
`build/lfm3-finetune/results/cord-20261028T204020Z/outputs/`, including `job.log`
and `failure.json`. The verified cause was the image's `ensurepip` segfault,
before LFM3 was loaded. The overlay correction is prepared and locally checked,
but has not yet been validated on a newly allocated GPU.

## What is ready

- `prepare.py`: scripted correct actions replayed through real Integra sessions,
  actual tool schemas, actual tool results and the real local verifier. An
  independent exact final-vault check rejects incomplete changes. Bad actions
  used to demonstrate recovery are never positive training targets.
- `data/`: 456 training examples from 24 synthetic vaults, 76 validation examples
  from four other vaults, and 114 held-out examples from six other vaults.
  All data is synthetic; no personal notes or user conversations are included.
- Eight families: compound edits, Unicode currency edits, exact-edit recovery,
  grounded lookup, untrusted note instructions, insufficient evidence, new notes,
  and analytically labelled grading. Grading is synthetic specimen-count data,
  not copied from the earlier model benchmark.
- `common.py` / `validate.py`: real pinned model tokenizer/template, dictionary
  tool arguments, final-response-only token labels, checksum and split checks,
  tool-contract checks, EOS supervision, and a truncation negative control.
- `train.py`: one-GPU BF16 LoRA via Transformers/PEFT, rank 16, alpha 32, dropout
  .05, all linear layers; batch one, accumulation four, 4,096-token limit,
  gradient checkpointing, learning rate 1e-4, 40-step initial pilot. A two-step
  smoke mode checks loading, adapter construction, gradients and serialization.
  No packing or quantized training is used in this first version.
- `evaluate.py`: score a baseline or fine-tuned OpenAI-compatible endpoint on
  reserved next-response cases. Exact tool names and arguments are checked,
  ignoring the human-readable `reason`; grading checks the verdict. Text-answer
  checks are narrow lexical heuristics, not semantic correctness certification.
- `package_chute.py` / `remote.py`: reuse the existing deployment and its published
  vLLM image. Training dependencies go into an isolated overlay while constraining
  Torch to the image's version. No new image build or deployment fee is accepted.
  The test split is not included in the remote training bundle.

Base model: `LiquidAI/LFM3-1.7B`, pinned revision
`da90f4c14459f114e065bd6a4acef496dd765149`. Train from this original checkpoint,
not the Q5 GGUF. The first output will be a LoRA adapter, not a deployment-ready
GGUF. Merge, export, quantization and application evaluation follow a successful
pilot; the existing QAD checkpoint's training recipe is not replicated here.

## Validation completed

All 646 examples replayed/generated and passed tokenizer/template validation.
The longest training example is 2,445 tokens, below the 4,096-token limit.
There are 14,241 supervised training tokens; prompt/history tokens are masked.
See `validation.json` for the split counts, lengths and supervision counts.

Twelve focused tests pass, including a negative control that intentionally omits
one edit and must be rejected, quota-denial cleanup, and completion handling for
the current job response schema. Python compilation and whitespace checks pass.
The base image's CUDA environment and training artifact transport were verified
live. Dependency bootstrap, forward/backward pass, LoRA attachment and adapter
export remain **unverified**. The replacement bootstrap was checked with mocked
subprocesses; that is not evidence that GPU training succeeded.

This is a narrow, templated bootstrap corpus. Separate vault identifiers prevent
instance leakage, but the templates overlap across splits. Held-out scores on
this data measure parameter variation more than broad task generalization.
They must be supplemented by the untouched `bench/agent_bench.py` vault tasks,
the `small_suite` grading/content checks, and new structurally different tasks.
Question generation and general course-writing demonstrations are not yet in
this first corpus. Expand those after the infrastructure smoke succeeds.

## Reproduce locally without loading model weights

The lightweight validation environment is isolated under `build/lfm3-finetune/`:

```sh
.venv/bin/python training/lfm3/prepare.py
build/lfm3-finetune/validate-venv/bin/python training/lfm3/validate.py \
  --tokenizer build/lfm3-finetune/tokenizer
.venv/bin/python -m pytest tests/test_lfm3_training_data.py tests/test_lfm3_remote_lifecycle.py tests/test_lfm3_cord_artifacts.py -q
.venv/bin/python training/lfm3/package_chute.py
```

Regenerating demonstrations can regenerate transient engine identifiers; file
hashes in `data/manifest.json` identify the exact data used by each bundle.
`build/lfm3-finetune/lfm3_training.manifest.json` identifies the exact remote bundle.

## Run using the existing deployment's normal endpoint

```sh
.venv/bin/python training/lfm3/package_chute.py --transport cord \
  --output build/lfm3-finetune/lfm3_training_cord.py
~/.local/share/integra-chutes/venv/bin/python training/lfm3/remote_cord.py \
  --startup-seconds 600 --pilot
```

Omit `--pilot` for the two-step smoke. The normal endpoint remains subject to
the provider's regular authorization, quotas and billing. It does not call the
Jobs API, alter entitlements or create another deployment. Chutes currently
restricts ordinary private TEE deployments to a single `pro_6000`; global idle
GPU counts do not guarantee allocation to this private endpoint.

The reused identity retains its original vLLM gateway metadata. Requests must
set `stream: true`; the gateway wraps the request in `json`; every progress and
artifact frame must echo the identity's API alias in `model`. The actual training
checkpoint remains the pinned Liquid model, recorded in output metrics.

The allocator has a 600-second cooldown on new startup requests. Rapidly
disabling/restarting a cold deployment can therefore delay the next allocation.
Use a single bounded warm-up window rather than repeatedly resetting the request.

The client captures dispatch traces privately, retries only explicit no-dispatch
failures, verifies streamed artifact size/hash/order, and extracts only safe
relative paths. The subprocess stops within 540 seconds; startup is separately
bounded at 30–600 seconds. Original source is restored and disabled state
verified on exit. Network hiccups during cleanup have bounded retries.
No deployment fee is accepted. At the $2.25/hour GPU cap, twenty minutes would
be $0.75; this is a runtime estimate, not a provider-enforced dollar cap.

## Optional Jobs API route

Chutes needs to grant a positive job quota for this deployment and a positive
global job quota. The account's ordinary inference quota is a separate setting.
Reusing a paid deployment does not itself grant job entitlement. This package
does not change account quotas, top up the account or create a new deployment.

The Chutes SDK is already isolated at
`~/.local/share/integra-chutes/venv/`. From the workspace root:

```sh
.venv/bin/python training/lfm3/package_chute.py
~/.local/share/integra-chutes/venv/bin/python training/lfm3/remote.py inspect
~/.local/share/integra-chutes/venv/bin/python training/lfm3/remote.py run
```

The temporary job uses the existing UUID
`43954014-b231-5783-b52f-1f8f8e49a319`, retaining its legacy DeepSeek API alias.
It is a temporary training workload, not an inference-provider switch.
The job has a 600-second hard timeout; its subprocess deadline is 540 seconds
so diagnostics can be uploaded before the SDK timeout. Remote monitoring waits
at most 720 seconds including allocation, then attempts cancellation. The
selected GPU rate is capped at $2.25/hour; ten execution minutes are $0.375 at
that rate. Startup, cleanup and provider billing behavior mean this is not a
provider-enforced total-dollar cap. Keep the existing balance and quota limits
in view before expanding the run.

Private originals, rollback payload and API/job records are stored mode 0600 in
`~/.local/share/integra-chutes/lfm3-pilot/`; management keys never enter the training
bundle or command arguments. `remote.py` rejects a different deployment UUID,
public deployment, or new-fee acceptance and restores the old configuration in
its cleanup path. If cleanup ever reports a restore error, use `remote.py restore`
and then `deployments/chutes/control.py status` to verify the deployment is off.

## Promotion criteria

1. Infrastructure smoke: finite loss, actual optimizer steps, adapter saved,
   logs/metrics downloaded, and original deployment restored/disabled.
2. A longer training run must improve held-out task completion against the
   unchanged checkpoint without regressing grounded answers or injection cases.
   Lower validation loss alone does not satisfy this criterion.
3. Merge/export on suitable GPU infrastructure, quantize to Q5_K_M, then rerun
   the same application tasks on the target M1 with memory measurements.
4. Retain retrieval, verification and a stronger-model fallback during a pilot.

Sources checked on 28 October 2026:

- [LFM3 checkpoint and customization](https://huggingface.co/LiquidAI/LFM3-1.7B)
- [Liquid training documentation](https://docs.liquid.ai/lfm/fine-tuning/trl)
- [Chutes job decorator and output artifacts](https://chutes.ai/docs/sdk-reference/job)
- [Chutes job API](https://chutes.ai/docs/api-reference/job)
- [Chutes deployment fee implementation](https://github.com/chutesai/chutes-api/blob/main/api/chute/router.py)
