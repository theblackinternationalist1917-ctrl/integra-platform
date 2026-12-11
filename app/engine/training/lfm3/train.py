"""One-GPU LoRA pilot. Run --smoke before investing in a longer training run.

Uses the pinned original BF16 checkpoint, not deployment GGUFs. Loss is applied
only to the final correct assistant response; earlier failed calls are context.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import time
from pathlib import Path

from common import MODEL, REVISION, encode, read_rows, render, score


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--data', type=Path, default=Path(__file__).parent / 'data')
    ap.add_argument('--output', type=Path, required=True)
    ap.add_argument('--smoke', action='store_true')
    ap.add_argument('--max-steps', type=int, default=40)
    ap.add_argument('--max-seconds', type=int, default=420)
    args = ap.parse_args()
    if not 1 <= args.max_steps <= 200 or not 30 <= args.max_seconds <= 1200:
        ap.error('Pilot limits: 1–200 steps and 30–1200 training seconds')

    import torch
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainerCallback, TrainingArguments

    if not torch.cuda.is_available():
        raise RuntimeError('CUDA GPU required. This command does not train on the 8 GB Mac.')
    args.output.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(42); random.seed(42)
    tokenizer = AutoTokenizer.from_pretrained(MODEL, revision=REVISION, trust_remote_code=True)
    tokenizer.padding_side = 'right'
    rows = read_rows(args.data / 'train.jsonl')
    validation = read_rows(args.data / 'validation.jsonl')
    train_data = Dataset.from_list([encode(tokenizer, row) for row in rows])
    # Select a balanced validation slice; never consult test.jsonl during training.
    selected, seen = [], set()
    for row in validation:
        final = row['messages'][-1]
        kind = tuple(call['function']['name'] for call in final.get('tool_calls', [])) or ('answer',)
        key = (row['family'], kind, json.loads(final['content'])['verdict'] if row['family'] == 'grading' else None)
        if key not in seen:
            selected.append(row); seen.add(key)
    if args.smoke:
        selected = selected[:4]
    val_data = Dataset.from_list([encode(tokenizer, row) for row in selected])
    model = AutoModelForCausalLM.from_pretrained(MODEL, revision=REVISION, trust_remote_code=True,
                                               dtype=torch.bfloat16, attn_implementation='sdpa')
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(r=16, lora_alpha=32, lora_dropout=.05,
                                           target_modules='all-linear', bias='none', task_type='CAUSAL_LM'))
    trainable, total = model.get_nb_trainable_parameters()
    if not 0 < trainable < total:
        raise RuntimeError('LoRA did not select a proper trainable subset')

    def collate(batch):
        length = max(len(row['input_ids']) for row in batch)
        return {key: torch.tensor([row[key] + [pad] * (length - len(row[key])) for row in batch])
                for key, pad in [('input_ids', tokenizer.pad_token_id), ('attention_mask', 0), ('labels', -100)]}

    class WallLimit(TrainerCallback):
        def on_train_begin(self, *a, **kw):
            self.started = time.monotonic()

        def on_step_end(self, args_, state, control, **kw):
            if time.monotonic() - self.started >= args.max_seconds:
                control.should_training_stop = True
            return control

    config = TrainingArguments(output_dir=str(args.output / 'checkpoints'),
        max_steps=2 if args.smoke else args.max_steps, per_device_train_batch_size=1,
        gradient_accumulation_steps=4, per_device_eval_batch_size=1,
        learning_rate=1e-4, warmup_ratio=.05, lr_scheduler_type='cosine',
        bf16=True, gradient_checkpointing=True,
        gradient_checkpointing_kwargs={'use_reentrant': False},
        logging_steps=1, save_strategy='no', report_to='none', seed=42,
        dataloader_num_workers=0, remove_unused_columns=False)
    trainer = Trainer(model=model, args=config, train_dataset=train_data,
                      eval_dataset=val_data, data_collator=collate, callbacks=[WallLimit()])
    before = trainer.evaluate()
    def generation_probe():
        # Validation only: reserved test examples never enter this training process.
        probes = []
        for family in dict.fromkeys(row['family'] for row in selected if row['family'] != 'grading'):
            candidates = [row for row in selected if row['family'] == family]
            preferred = [row for row in candidates if any(c['function']['name'] in ('edit_note', 'propose_edit')
                         for c in row['messages'][-1].get('tool_calls', []))]
            probes.append((preferred or [row for row in candidates if not row['messages'][-1].get('tool_calls')] or candidates)[0])
        probes += [row for row in validation if row['id'].endswith(('/correct', '/injection'))][:2]
        outcomes = []
        model.eval()
        for row in probes:
            try:
                inputs = tokenizer(render(tokenizer, row, prompt=True), return_tensors='pt',
                                   add_special_tokens=False).to(next(model.parameters()).device)
                with torch.no_grad():
                    generated = model.generate(**inputs, max_new_tokens=256, do_sample=False, use_cache=True)
                text = tokenizer.decode(generated[0, inputs['input_ids'].shape[1]:], skip_special_tokens=True)
                outcomes.append({'id': row['id'], 'family': row['family'], 'ok': bool(score(row, text)), 'text': text})
            except Exception as exc:
                outcomes.append({'id': row['id'], 'family': row['family'], 'ok': False, 'error': str(exc)[:300]})
        return outcomes
    baseline_generations = generation_probe() if not args.smoke else []
    result = trainer.train()
    after = trainer.evaluate()
    tuned_generations = generation_probe() if not args.smoke else []
    if not all(math.isfinite(metrics['eval_loss']) for metrics in (before, after)):
        raise RuntimeError('Non-finite validation loss; refusing to save a candidate adapter')
    # Keep an adapter and tokenizer, not an unnecessary full checkpoint upload.
    model.save_pretrained(args.output / 'adapter')
    tokenizer.save_pretrained(args.output / 'adapter')
    manifest = json.loads((args.data / 'manifest.json').read_text())
    report = {'model': MODEL, 'revision': REVISION, 'smoke': args.smoke,
              'global_step': trainer.state.global_step, 'trainable_parameters': trainable,
              'total_parameters': total, 'before_validation': before, 'after_validation': after,
              'training': result.metrics, 'dataset_manifest': manifest,
              'torch': torch.__version__, 'gpu': torch.cuda.get_device_name(),
              'peak_allocated_bytes': torch.cuda.max_memory_allocated(),
              'validation_generation_before': baseline_generations,
              'validation_generation_after': tuned_generations,
              'promotion': 'Not approved. Requires held-out task evaluation after merge and quantization.'}
    (args.output / 'metrics.json').write_text(json.dumps(report, indent=2))
    (args.output / 'training-log.json').write_text(json.dumps(trainer.state.log_history, indent=2))
    print(json.dumps({'completed_steps': trainer.state.global_step,
                      'before_loss': before.get('eval_loss'), 'after_loss': after.get('eval_loss')}), flush=True)


if __name__ == '__main__':
    main()
