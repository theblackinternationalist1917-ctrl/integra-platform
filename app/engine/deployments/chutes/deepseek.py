"""Private custom weights for Integra; never uses the public model catalogue."""

from chutes.chute import NodeSelector
from chutes.chute.template.vllm import build_vllm_chute

MODEL = "huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated"
REVISION = "939b7e288235a393e2aac8a16ddc3d48f9406f03"

chute = build_vllm_chute(
    username="afrophoenix1952",
    model_name=MODEL,
    revision=REVISION,
    # Published Chutes vLLM 0.30.0 image; SDK 0.6.9's default image is unavailable.
    image="0cf89fbb-b921-5e7f-becd-34662526f085",
    tagline="Integra private abliterated DeepSeek R1 32B distill",
    readme="Custom abliterated weights. One instance; shuts down after 60 idle seconds.",
    node_selector=NodeSelector(
        gpu_count=1,
        min_vram_gb_per_gpu=96,
        include=["pro_6000"],
        max_hourly_price_per_gpu=1.80,
    ),
    concurrency=1,
    max_instances=1,
    shutdown_after_seconds=60,
    tee=True,
    engine_args="--dtype bfloat16 --max-model-len 8192 --gpu-memory-utilization 0.90",
)
