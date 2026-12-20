import argparse
import gc
import inspect
import json
import time
from pathlib import Path

import torch
from datasets import Dataset
from peft import LoraConfig, PeftModel, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from trl import SFTConfig, SFTTrainer

ROOT_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DATA = ROOT_DIR / "data" / "codexity_verified.jsonl"
DEFAULT_OUT = ROOT_DIR / "models" / "codexity-coder-1.5b"


def load_verified_dataset(path: Path, eval_count: int = 5) -> tuple[Dataset, Dataset]:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        item = json.loads(line)
        if "messages" in item and len(item["messages"]) >= 2:
            rows.append({"messages": item["messages"], "task_type": item.get("task_type", "unknown")})

    if len(rows) < 6:
        raise SystemExit(f"Need at least 6 verified rows in {path}, found {len(rows)}.")

    ds = Dataset.from_list(rows).shuffle(seed=42)
    eval_n = min(eval_count, max(1, len(ds) // 6))
    split = ds.train_test_split(test_size=eval_n, seed=42)
    return split["train"], split["test"]


def can_use_4bit() -> bool:
    if not torch.cuda.is_available():
        return False
    try:
        import bitsandbytes as bnb  # noqa: F401
        return True
    except Exception:
        return False


def build_sft_config(output_dir: Path, epochs: int, lr: float, max_length: int, use_4bit: bool) -> SFTConfig:
    sig = inspect.signature(SFTConfig.__init__).parameters
    kwargs = {
        "output_dir": str(output_dir),
        "num_train_epochs": epochs,
        "per_device_train_batch_size": 1,
        "per_device_eval_batch_size": 1,
        "gradient_accumulation_steps": 4,
        "learning_rate": lr,
        "lr_scheduler_type": "cosine",
        "warmup_steps": 2,
        "logging_steps": 2,
        "save_strategy": "no",
        "bf16": torch.cuda.is_available(),
        "fp16": False,
        "gradient_checkpointing": True,
        "gradient_checkpointing_kwargs": {"use_reentrant": False},
        "optim": "paged_adamw_8bit" if use_4bit else "adamw_torch",
        "weight_decay": 0.01,
        "max_grad_norm": 1.0,
        "report_to": "none",
        "seed": 42,
    }
    if "eval_strategy" in sig:
        kwargs["eval_strategy"] = "epoch"
    elif "evaluation_strategy" in sig:
        kwargs["evaluation_strategy"] = "epoch"

    if "max_length" in sig:
        kwargs["max_length"] = max_length
    elif "max_seq_length" in sig:
        kwargs["max_seq_length"] = max_length

    if "packing" in sig:
        kwargs["packing"] = False

    valid_kwargs = {k: v for k, v in kwargs.items() if k in sig}
    return SFTConfig(**valid_kwargs)


def run_quick_probe(model, tokenizer, title: str) -> None:
    model.eval()
    messages = [
        {
            "role": "system",
            "content": (
                "You are Codexity-Coder, a precise software engineering and competitive programming assistant. "
                "Give a brief explanation, then provide the COMPLETE, runnable Python solution inside a single "
                "```python fenced code block with no placeholders."
            ),
        },
        {
            "role": "user",
            "content": (
                "Fix the bug in this Python function that finds the first duplicate value in a list (or returns -1):\n"
                "```python\n"
                "def first_duplicate(nums):\n"
                "    seen = []\n"
                "    for x in nums:\n"
                "        seen.append(x)\n"
                "        if x in seen:\n"
                "            return x\n"
                "    return -1\n"
                "```\n"
                "Error: `first_duplicate([1, 2, 3, 2])` returned `1` instead of `2`."
            ),
        },
    ]
    prompt_text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tokenizer(prompt_text, return_tensors="pt").to(model.device)
    with torch.no_grad():
        out = model.generate(
            **inputs,
            max_new_tokens=220,
            do_sample=False,
            pad_token_id=tokenizer.pad_token_id,
        )
    reply = tokenizer.decode(out[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True)
    print(f"\n--- Probe [{title}] ---")
    print(reply.strip())
    print("-" * 50)


def main():
    parser = argparse.ArgumentParser(description="Fine-tune Codexity-Coder with QLoRA/LoRA.")
    parser.add_argument("--base-model", default="Qwen/Qwen2.5-Coder-1.5B-Instruct")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--lr", type=float, default=1.5e-4)
    parser.add_argument("--max-length", type=int, default=1024)
    parser.add_argument("--no-4bit", action="store_true", help="Force native bf16 LoRA instead of 4-bit QLoRA")
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--skip-merge", action="store_true", help="Skip merging LoRA into standalone bf16 weights")
    args = parser.parse_args()

    adapter_dir = args.out_dir / "lora_adapter"
    merged_dir = args.out_dir / "merged_bf16"
    args.out_dir.mkdir(parents=True, exist_ok=True)

    train_ds, eval_ds = load_verified_dataset(args.data)
    use_4bit = (not args.no_4bit) and can_use_4bit()

    print("=== Codexity-Coder Fine-Tuning (Module 2D) ===")
    print(f"Base model:   {args.base_model}")
    print(f"Dataset:      {len(train_ds)} train / {len(eval_ds)} eval verified rows")
    print(f"Mode:         {'4-bit NF4 QLoRA (bf16 compute)' if use_4bit else 'Native bf16 LoRA'}")
    print(f"GPU:          {torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'}\n")

    tokenizer = AutoTokenizer.from_pretrained(args.base_model)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"

    load_kwargs = {"device_map": "auto"}
    if use_4bit:
        load_kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16,
        )
    else:
        load_kwargs["torch_dtype"] = torch.bfloat16

    try:
        model = AutoModelForCausalLM.from_pretrained(args.base_model, **load_kwargs)
    except Exception as exc:
        if use_4bit:
            print(f"! 4-bit load failed ({exc}). Falling back to native bf16 LoRA...")
            use_4bit = False
            model = AutoModelForCausalLM.from_pretrained(
                args.base_model,
                device_map="auto",
                torch_dtype=torch.bfloat16,
            )
        else:
            raise

    model.config.use_cache = False
    if use_4bit:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)

    lora_config = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_r * 2,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=[
            "q_proj", "k_proj", "v_proj", "o_proj",
            "gate_proj", "up_proj", "down_proj",
        ],
    )

    sft_config = build_sft_config(
        output_dir=args.out_dir / "checkpoints",
        epochs=args.epochs,
        lr=args.lr,
        max_length=args.max_length,
        use_4bit=use_4bit,
    )

    trainer_sig = inspect.signature(SFTTrainer.__init__).parameters
    trainer_kwargs = {
        "model": model,
        "args": sft_config,
        "train_dataset": train_ds,
        "eval_dataset": eval_ds,
        "peft_config": lora_config,
    }
    if "processing_class" in trainer_sig:
        trainer_kwargs["processing_class"] = tokenizer
    else:
        trainer_kwargs["tokenizer"] = tokenizer

    trainer = SFTTrainer(**trainer_kwargs)
    trainer.model.print_trainable_parameters()

    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()

    t0 = time.perf_counter()
    train_result = trainer.train()
    elapsed = time.perf_counter() - t0
    eval_metrics = trainer.evaluate()

    peak_vram = (
        torch.cuda.max_memory_allocated() / (1024 ** 2) if torch.cuda.is_available() else 0.0
    )
    print(f"\n✓ Training complete in {elapsed:.1f}s | Train loss: {train_result.training_loss:.4f} | Eval loss: {eval_metrics.get('eval_loss', -1):.4f} | Peak VRAM: {peak_vram:.0f} MB")

    # Save lightweight LoRA adapter (~35-70 MB)
    trainer.model.save_pretrained(adapter_dir)
    tokenizer.save_pretrained(adapter_dir)
    print(f"✓ Saved LoRA adapter to: {adapter_dir}")

    # Quick live test on an unseen debug problem
    trainer.model.config.use_cache = True
    run_quick_probe(trainer.model, tokenizer, "Fine-tuned Codexity-Coder")

    # Release GPU memory before merging on CPU RAM (never merge directly into 4-bit weights)
    del trainer, model
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    if not args.skip_merge:
        print("\nMerging LoRA adapter into clean bfloat16 base weights on CPU RAM...")
        base_bf16 = AutoModelForCausalLM.from_pretrained(
            args.base_model,
            torch_dtype=torch.bfloat16,
            device_map="cpu",
            low_cpu_mem_usage=True,
        )
        peft_model = PeftModel.from_pretrained(base_bf16, adapter_dir)
        merged = peft_model.merge_and_unload()
        merged_dir.mkdir(parents=True, exist_ok=True)
        merged.save_pretrained(merged_dir, safe_serialization=True)
        tokenizer.save_pretrained(merged_dir)
        print(f"✓ Exported standalone merged model to: {merged_dir}")


if __name__ == "__main__":
    main()
