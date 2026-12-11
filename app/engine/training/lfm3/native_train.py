"""In-process LoRA SFT using only the image's installed Torch/Transformers.

No installer, subprocess, Arrow, Accelerate or PEFT is needed on the GPU worker.
Adapters are exported in PEFT's ordinary LoRA file/config format and checked
against PEFT on a tiny local model before using this runner remotely.
"""
from __future__ import annotations

import gc
import json
import math
import random
import time
from pathlib import Path

from common import MODEL, REVISION, encode, read_rows, render, score


def attach_lora(model, rank=16, alpha=32, dropout=.05):
    import torch
    from torch import nn

    class Linear(nn.Module):
        def __init__(self, base):
            super().__init__()
            self.base_layer = base
            self.lora_A = nn.Linear(base.in_features, rank, bias=False, device=base.weight.device)
            self.lora_B = nn.Linear(rank, base.out_features, bias=False, device=base.weight.device)
            nn.init.kaiming_uniform_(self.lora_A.weight, a=math.sqrt(5))
            nn.init.zeros_(self.lora_B.weight)
            self.dropout = nn.Dropout(dropout)

        @property
        def weight(self):
            return self.base_layer.weight

        @property
        def bias(self):
            return self.base_layer.bias

        def forward(self, x):
            base = self.base_layer(x)
            update = self.lora_B(self.lora_A(self.dropout(x.to(self.lora_A.weight.dtype))))
            return base + update.to(base.dtype) * (alpha / rank)

    for parameter in model.parameters():
        parameter.requires_grad_(False)
    output_layer = model.get_output_embeddings() if hasattr(model, 'get_output_embeddings') else None
    layers = {}
    for name, module in list(model.named_modules()):
        if isinstance(module, nn.Linear) and module is not output_layer:
            parent_name, _, leaf = name.rpartition('.')
            parent = model.get_submodule(parent_name) if parent_name else model
            wrapped = Linear(module)
            setattr(parent, leaf, wrapped)
            layers[name] = wrapped
    if not layers:
        raise RuntimeError('No linear layers selected for LoRA')
    return layers


def save_adapter(layers, destination, *, base_model=MODEL, revision=REVISION, rank=16, alpha=32, dropout=.05):
    from safetensors.torch import save_file
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    weights = {}
    for name, layer in layers.items():
        for key in ('lora_A', 'lora_B'):
            weights[f'base_model.model.{name}.{key}.weight'] = getattr(layer, key).weight.detach().cpu().contiguous()
    save_file(weights, str(destination / 'adapter_model.safetensors'), metadata={'format': 'pt'})
    config = {'base_model_name_or_path': base_model, 'revision': revision,
              'peft_type': 'LORA', 'task_type': 'CAUSAL_LM', 'inference_mode': True,
              'r': rank, 'lora_alpha': alpha, 'lora_dropout': dropout, 'bias': 'none',
              'fan_in_fan_out': False, 'target_modules': sorted({name.rsplit('.', 1)[-1] for name in layers}),
              'modules_to_save': None, 'use_rslora': False, 'use_dora': False}
    (destination / 'adapter_config.json').write_text(json.dumps(config, indent=2))


def train(data, output, *, smoke=False, max_steps=40, max_seconds=360):
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    data, output = Path(data), Path(output)
    output.mkdir(parents=True, exist_ok=True)
    log = (output / 'job.log').open('a', buffering=1)
    def report(event, **values):
        log.write(json.dumps({'event': event, **values}) + '\n')
    model = optimizer = None
    started = time.monotonic()
    deadline = started + 480
    try:
        if not torch.cuda.is_available():
            raise RuntimeError('A CUDA GPU is required')
        torch.manual_seed(42)
        rng = random.Random(42)
        report('loading', torch=torch.__version__, gpu=torch.cuda.get_device_name(), executor='native-in-process')
        tokenizer = AutoTokenizer.from_pretrained(MODEL, revision=REVISION, trust_remote_code=True)
        training = [encode(tokenizer, row) for row in read_rows(data / 'train.jsonl')]
        validation, seen = [], set()
        for row in read_rows(data / 'validation.jsonl'):
            final = row['messages'][-1]
            kind = tuple(call['function']['name'] for call in final.get('tool_calls', [])) or ('answer',)
            key = (row['family'], kind, json.loads(final['content'])['verdict'] if row['family'] == 'grading' else None)
            if key not in seen:
                seen.add(key); validation.append(row)
        if smoke:
            validation = validation[:4]
        model = AutoModelForCausalLM.from_pretrained(MODEL, revision=REVISION, trust_remote_code=True,
                       dtype=torch.bfloat16, attn_implementation='sdpa').to('cuda')
        model.config.use_cache = False
        layers = attach_lora(model)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={'use_reentrant': False})
        parameters = [p for p in model.parameters() if p.requires_grad]
        report('loaded', lora_layers=len(layers), trainable_parameters=sum(p.numel() for p in parameters))

        def batch(row):
            return {k: torch.tensor([v], device='cuda') for k, v in row.items()}

        def evaluate():
            model.eval()
            total, count = 0., 0
            with torch.no_grad():
                for row in validation:
                    values = encode(tokenizer, row)
                    n = sum(x != -100 for x in values['labels'][1:])
                    loss = float(model(**batch(values)).loss)
                    total += loss * n; count += n
            result = total / count
            if not math.isfinite(result):
                raise RuntimeError('Non-finite validation loss')
            return result

        before = evaluate()
        report('baseline', validation_loss=before)
        optimizer = torch.optim.AdamW(parameters, lr=1e-4, weight_decay=0.)
        steps = 2 if smoke else max_steps
        order = list(range(len(training))); rng.shuffle(order)
        position, history = 0, []
        model.train()
        training_started = time.monotonic()
        for step in range(steps):
            if time.monotonic() > min(deadline - 40, training_started + max_seconds):
                break
            optimizer.zero_grad(set_to_none=True)
            learning_rate = 1e-4 * min(1., (step + 1) / 2) * .5 * (1 + math.cos(math.pi * step / steps))
            for group in optimizer.param_groups:
                group['lr'] = learning_rate
            accumulated = 0.
            for _ in range(4):
                if position == len(order):
                    rng.shuffle(order); position = 0
                values = training[order[position]]; position += 1
                loss = model(**batch(values)).loss
                if not torch.isfinite(loss):
                    raise RuntimeError('Non-finite training loss')
                accumulated += float(loss.detach()) / 4
                (loss / 4).backward()
            norm = float(torch.nn.utils.clip_grad_norm_(parameters, 1.))
            if not math.isfinite(norm):
                raise RuntimeError('Non-finite adapter gradient')
            optimizer.step()
            history.append({'step': step + 1, 'loss': accumulated, 'gradient_norm': norm, 'learning_rate': learning_rate})
            report('optimizer_step', **history[-1])
        if not history:
            raise RuntimeError('No optimizer steps completed before the deadline')
        after = evaluate()
        update_norm = math.sqrt(sum(float(layer.lora_B.weight.detach().float().square().sum()) for layer in layers.values()))
        if not math.isfinite(update_norm) or update_norm <= 0:
            raise RuntimeError('Adapter weights did not receive a finite update')
        save_adapter(layers, output / 'adapter')
        tokenizer.save_pretrained(output / 'adapter')
        metrics = {'model': MODEL, 'revision': REVISION, 'executor': 'native-in-process',
                   'global_step': len(history), 'smoke': smoke,
                   'before_validation': {'eval_loss': before}, 'after_validation': {'eval_loss': after},
                   'trainable_parameters': sum(p.numel() for p in parameters),
                   'lora_B_l2': update_norm, 'peak_allocated_bytes': torch.cuda.max_memory_allocated(),
                   'gpu': torch.cuda.get_device_name(), 'torch': torch.__version__,
                   'dataset_manifest': json.loads((data / 'manifest.json').read_text()),
                   'elapsed_seconds': round(time.monotonic() - started, 2),
                   'promotion': 'Unapproved pilot adapter; requires held-out task evaluation after export.'}
        (output / 'metrics.json').write_text(json.dumps(metrics, indent=2))
        (output / 'training-log.json').write_text(json.dumps(history, indent=2))
        report('completed', steps=len(history), before_loss=before, after_loss=after, adapter_update_l2=update_norm)
        return metrics
    finally:
        log.close()
        del optimizer, model
        gc.collect()
        torch.cuda.empty_cache()
