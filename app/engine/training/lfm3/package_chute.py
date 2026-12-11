"""Package a training job for the existing private deployment and published image.

No image build, new deployment identity, model upload, or paid call is made here.
The held-out test split is intentionally excluded from the remote training bundle.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import zipfile
from pathlib import Path

HERE = Path(__file__).parent
TEMPLATE = '''"""Integra LFM3 LoRA job on the existing private Chutes identity."""
from chutes.chute import Chute, NodeSelector

chute = Chute(username="afrophoenix1952",
    name="huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated",
    image="0cf89fbb-b921-5e7f-becd-34662526f085",
    tagline="Integra LFM3 training pilot (temporary)",
    readme="Private bounded training job; existing Qwen configuration retained for restoration.",
    node_selector=NodeSelector(gpu_count=1, min_vram_gb_per_gpu=96,
                              include=["pro_6000"], max_hourly_price_per_gpu=2.25),
    concurrency=1, max_instances=1, shutdown_after_seconds=60,
    tee=True, allow_external_egress=True, lock_modules=False)

BUNDLE = "__BUNDLE__"
DIGEST = "__DIGEST__"

@chute.job(timeout=600, upload=True, ssh=False)
async def train(self, **job_data):
    import asyncio, base64, hashlib, importlib.metadata, io, json, os, signal, sys, tempfile, time, zipfile
    from pathlib import Path
    output = Path(job_data["output_dir"])
    work = Path(tempfile.mkdtemp(prefix="integra-lfm3-work-", dir="/tmp"))
    archive = base64.b64decode(BUNDLE)
    if hashlib.sha256(archive).hexdigest() != DIGEST:
        raise ValueError("Training bundle checksum mismatch")
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for name in z.namelist():
            if name.startswith("/") or ".." in Path(name).parts:
                raise ValueError("Invalid training bundle path")
        z.extractall(work)
    process = None
    deadline = time.monotonic() + 540  # return diagnostics before the SDK's hard timeout
    async def run(*command):
        nonlocal process
        with (output / "job.log").open("ab") as log:
            process = await asyncio.create_subprocess_exec(*command, stdout=log,
                stderr=asyncio.subprocess.STDOUT, start_new_session=True,
                env={**os.environ, "HF_HOME": str(work / "hf-cache"),
                     "WANDB_DISABLED": "true", "TOKENIZERS_PARALLELISM": "false",
                     "PYTHONPATH": str(work / "deps") + ":" + str(work)})
            code = await asyncio.wait_for(process.wait(), timeout=max(.1, deadline - time.monotonic()))
            if code:
                raise RuntimeError(f"Training subprocess exited {code}; see job.log")
    try:
        # Keep the image's executable and CUDA Torch. ensurepip in a new venv
        # crashes in this published TEE image, so resolve against installed
        # packages, then install only the required wheels into an isolated overlay.
        python = sys.executable
        (work / "constraints.txt").write_text("torch==" + importlib.metadata.version("torch") + "\\n")
        await run(python, "-m", "pip", "install", "--dry-run", "--only-binary=:all:",
                  "--report", str(work / "install-plan.json"), "-r", str(work / "requirements.txt"),
                  "-c", str(work / "constraints.txt"))
        plan = json.loads((work / "install-plan.json").read_text())
        wheels = [item["download_info"]["url"] for item in plan["install"]]
        if any(item["metadata"]["name"].lower() == "torch" for item in plan["install"]):
            raise RuntimeError("Refusing to replace the image's CUDA Torch")
        if wheels:
            await run(python, "-m", "pip", "install", "--no-deps", "--target", str(work / "deps"), *wheels)
        await run(python, "-c", "import torch,transformers,peft,datasets,accelerate; "
                  "print(torch.__version__,transformers.__version__); assert torch.cuda.is_available()")
        command = [python, str(work / "train.py"), "--data", str(work / "data"),
                   "--output", str(output), "--max-seconds", "360"]
        if job_data.get("smoke", True):
            command.append("--smoke")
        else:
            command += ["--max-steps", "40"]
        await run(*command)
        return {"status": "completed", "bundle_sha256": DIGEST,
                "metrics": json.loads((output / "metrics.json").read_text())}
    except Exception as exc:
        # Return normally so Chutes uploads the diagnostic log on failure too.
        (output / "failure.json").write_text(json.dumps({"error": str(exc)}))
        return {"status": "failed", "error": str(exc)}
    finally:
        if process is not None and process.returncode is None:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                await asyncio.wait_for(process.wait(), timeout=5)
            except asyncio.TimeoutError:
                os.killpg(process.pid, signal.SIGKILL)
                await process.wait()
'''


NATIVE = '''@chute.job(timeout=600, upload=True, ssh=False)
async def train(self, **job_data):
    import asyncio, base64, hashlib, importlib.util, io, json, os, sys, tempfile, traceback, zipfile
    from pathlib import Path
    output = Path(job_data["output_dir"])
    work = Path(tempfile.mkdtemp(prefix="integra-lfm3-native-", dir="/tmp"))
    archive = base64.b64decode(BUNDLE)
    if hashlib.sha256(archive).hexdigest() != DIGEST:
        raise ValueError("Training bundle checksum mismatch")
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for name in z.namelist():
            if name.startswith("/") or ".." in Path(name).parts:
                raise ValueError("Invalid training bundle path")
        z.extractall(work)
    previous_home = os.environ.get("HF_HOME")
    sys.path.insert(0, str(work))
    os.environ["HF_HOME"] = str(work / "hf-cache")
    try:
        spec = importlib.util.spec_from_file_location("integra_native_train", work / "native_train.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        metrics = await asyncio.wait_for(asyncio.to_thread(module.train,
            data=str(work / "data"), output=str(output), smoke=bool(job_data.get("smoke", True)),
            max_steps=40, max_seconds=360), timeout=510)
        return {"status": "completed", "bundle_sha256": DIGEST, "metrics": metrics}
    except Exception as exc:
        with (output / "job.log").open("a") as log:
            log.write(traceback.format_exc())
        (output / "failure.json").write_text(json.dumps({"error": str(exc)}))
        return {"status": "failed", "error": str(exc)}
    finally:
        if str(work) in sys.path:
            sys.path.remove(str(work))
        if previous_home is None:
            os.environ.pop("HF_HOME", None)
        else:
            os.environ["HF_HOME"] = previous_home
'''


CORD = '''

@chute.cord(public_api_path="/training_health")
async def training_health(self, inputs: dict):
    import importlib.metadata, sys, torch
    return {"cuda": torch.cuda.is_available(), "torch": torch.__version__,
            "transformers": importlib.metadata.version("transformers"), "python": sys.version.split()[0]}

@chute.cord(public_api_path="/train", stream=True, output_content_type="text/event-stream")
async def train(self, inputs: dict):
    import asyncio, base64, hashlib, io, json, tempfile, zipfile
    from pathlib import Path
    # The existing identity retains vLLM gateway metadata, which wraps the body.
    inputs = inputs.get("json", inputs)
    output = Path(tempfile.mkdtemp(prefix="integra-lfm3-output-", dir="/tmp"))
    task = asyncio.create_task(_run_training(self, output_dir=str(output), smoke=bool(inputs.get("smoke", True))))
    def event(value):
        # The reused vLLM identity validates the namespace on all stream frames,
        # including non-chat function paths. Echo its existing API alias.
        return "data: " + json.dumps({"model": self.name, **value}) + "\\n\\n"
    try:
        yield event({"event": "started", "smoke": bool(inputs.get("smoke", True))})
        while not task.done():
            await asyncio.wait([task], timeout=5)
            if not task.done():
                log = output / "job.log"
                tail = log.read_text(errors="replace")[-600:] if log.exists() else "Starting training environment"
                yield event({"event": "progress", "log_tail": tail})
        result = await task
        # Return the actual artifacts over this bounded request. No background
        # job service, public model upload or external storage credentials.
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(output.rglob("*")):
                if path.is_file():
                    archive.write(path, path.relative_to(output).as_posix())
        data = buffer.getvalue()
        yield event({"event": "artifact_start", "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        for offset in range(0, len(data), 49152):
            yield event({"event": "artifact_chunk", "offset": offset,
                         "data": base64.b64encode(data[offset:offset + 49152]).decode()})
        yield event({"event": "complete", "result": result})
    finally:
        if not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
'''


def package(destination, transport='job', executor='subprocess'):
    buffer = io.BytesIO()
    included = ['common.py', 'train.py', 'native_train.py', 'requirements.txt', 'data/train.jsonl',
                'data/validation.jsonl', 'data/manifest.json']
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in included:
            # Fixed timestamps make repeat packaging byte-for-byte reproducible.
            info = zipfile.ZipInfo(name, date_time=(2026, 10, 28, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, (HERE / name).read_bytes())
    raw = buffer.getvalue()
    digest = hashlib.sha256(raw).hexdigest()
    template = TEMPLATE if executor == 'subprocess' else TEMPLATE.split('@chute.job(')[0] + NATIVE
    source = template.replace('__BUNDLE__', base64.b64encode(raw).decode()).replace('__DIGEST__', digest)
    if transport == 'cord':
        source = source.replace('@chute.job(timeout=600, upload=True, ssh=False)\nasync def train(',
                                'async def _run_training(') + CORD
    if len(source) > 150000:
        raise ValueError('Training code exceeds the provider code-size limit')
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(source)
    metadata = {'sha256': digest, 'archive_bytes': len(raw), 'code_bytes': len(source.encode()),
                'files': included, 'test_split_uploaded': False, 'transport': transport, 'executor': executor,
                'subprocess_deadline_seconds': 540, 'job_timeout_seconds': 600 if transport == 'job' else None,
                'max_gpu_hourly_usd': 2.25, 'new_deployment_fee_acceptance': False}
    destination.with_suffix('.manifest.json').write_text(json.dumps(metadata, indent=2))
    print(json.dumps(metadata, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=HERE.parents[1] / 'build/lfm3-finetune/lfm3_training.py')
    parser.add_argument('--transport', choices=['job', 'cord'], default='job')
    parser.add_argument('--executor', choices=['subprocess', 'native'], default='subprocess')
    args = parser.parse_args()
    package(args.output, args.transport, args.executor)
