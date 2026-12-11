# Integra private Qwen on Chutes

Selected weights: [twolven/Qwen3.8-27B-abliterated-AWQ-MTP](https://huggingface.co/twolven/Qwen3.8-27B-abliterated-AWQ-MTP),
revision `c2f5341e7c9a1c55e6d61cfc8e6d0ca897bd7443`. 4-bit (compressed-tensors) checkpoint: approximately 19.6 GB. Previous weights: darrellbest/Qwen3.8-27B-Heretic (BF16, 55.6 GB).
The model runs on Chutes, not on this Mac. Local scripts only control its remote deployment.

## Actual deployment

- Deployment UUID: `43954014-b231-5783-b52f-1f8f8e49a319`.
- Source: `qwen.py`; serving image: Chutes vLLM 0.30.0.
- One 96 GB RTX Pro 6000; one instance; one concurrent request; 8192 context.
- Server options enable Qwen tool parsing, disable thinking by default, and use text-only serving.
- Automatic idle shutdown after 60 seconds; manual disable stops instances and blocks invocation.
- The existing deployment was updated with Qwen without accepting or paying a second deployment fee.
- Its internal name and HTTPS host still contain the original DeepSeek name. This is an API
  compatibility alias only. The actual Hugging Face repo is the Qwen MODEL constant in qwen.py.
- The original `deepseek.py` is retained solely as the prior configuration.

The first deployment cost $5.40 from the user's $10 top-up. After the Qwen update the
account balance was still $4.60. GPU runtime is listed at $1.80/hour ($0.03/minute).
Auto top-up is off. A 60-second idle tail can cost $0.03; startup can also consume runtime.
A five-minute running window is approximately $0.15, not a guaranteed provider spending cap.

## Verification and remaining work

Chutes accepted the pinned Qwen deployment, but this is not evidence of successful inference.
Both the previous model and Qwen startup attempts failed to obtain a GPU instance.
The Qwen check waited approximately 190 seconds, then disabled the deployment.
The account balance remained $4.60; neither tool use nor political response was tested.
`python3 check_remote.py` runs just one two-round tool test and one PRC-analysis
prompt after startup, with a five-minute startup limit and finally-disable cleanup.
Do not mark Integra's tool role ready or switch its active provider until a normal completion
and a two-round function-call test pass on this private endpoint. The runtime profile deliberately
keeps provider_tools=false until that evidence exists. Existing Integra settings are unchanged.

## Remote controls

Double-click **Start Remote Qwen.command** for a five-minute enabled window, or
**Stop Remote Qwen.command** to disable immediately. Closing/killing the control process
can prevent the final stop request; Chutes' server-side idle timeout remains the fallback.
Continuous traffic can keep an enabled chute running. Run status after stopping.

From this directory:

```sh
python3 control.py status
python3 control.py session --minutes 5
python3 control.py off
```

The scripts use private local state in `~/.local/share/integra-chutes/`:
`deployment.json` and a mode-0600 `management.key`. They are never committed.
CHUTES_ID and CHUTES_MANAGEMENT_KEY may override those defaults. No credential appears in command
arguments. The SDK is isolated in `~/.local/share/integra-chutes/venv`; the engine venv is unchanged.

## Integra connection once inference passes

Integra GUI already supports Settings → AI service → Another service. Use the private
endpoint in runtime.example.toml, its API alias as the model name, and a chute-scoped
invocation key stored through Integra's key store. Never put the management key into the renderer
or replace an existing provider key. Both Experimental Harness and Integra GUI remain available
for the eventual live tool-loop check.

Do not delete and redeploy just to turn the GPU on or off. New deployments incur a fee.
The current configuration was updated through the Chutes API with fee acceptance disabled.

Sources:
- https://chutes.ai/pricing
- https://chutes.ai/docs/cli/deploy
- https://recipes.vllm.ai/Qwen/Qwen3.8-27B
- https://github.com/chutesai/chutes-api/blob/main/api/chute/router.py
