import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "codexity_verified.jsonl"
DST = ROOT / "data" / "codexity_verified_clean.jsonl"
CODE_BLOCK_RE = re.compile(r"(```(?:python|py)?\s*\n)([\s\S]*?)(```)", re.IGNORECASE)


def strip_self_tests(code: str) -> str:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code

    lines = code.splitlines()
    drop = set()
    for node in tree.body:
        should_drop = False
        if isinstance(node, ast.Assert):
            should_drop = True
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if node.name in {"check", "run_tests", "test", "tests"} or node.name.startswith("test_"):
                should_drop = True
        elif isinstance(node, ast.If):
            cond = ast.unparse(node.test)
            if "__name__" in cond and "__main__" in cond:
                should_drop = True
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            fn = node.value.func
            if isinstance(fn, ast.Name) and (
                fn.id in {"check", "run_tests", "test", "tests", "print"} or fn.id.startswith("test_")
            ):
                should_drop = True
        if should_drop:
            start = node.decorator_list[0].lineno if getattr(node, "decorator_list", None) else node.lineno
            for ln in range(start, node.end_lineno + 1):
                drop.add(ln - 1)

    kept = [line for idx, line in enumerate(lines) if idx not in drop]
    # Remove trailing blank lines or dangling "# Run the check..." comments
    while kept and (not kept[-1].strip() or kept[-1].lstrip().startswith("#")):
        kept.pop()

    # Collapse 3+ consecutive blank lines down to 2
    cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip()
    return cleaned


def clean_reply(text: str) -> str:
    def _replace(match: re.Match) -> str:
        open_fence, body, close_fence = match.groups()
        stripped = strip_self_tests(body)
        return f"{open_fence}{stripped}\n{close_fence}"

    # Replace only the largest fenced Python block so short snippets in prose stay intact
    matches = list(CODE_BLOCK_RE.finditer(text))
    if not matches:
        return text
    biggest = max(matches, key=lambda m: len(m.group(2)))
    return text[: biggest.start()] + _replace(biggest) + text[biggest.end() :]


def main():
    rows = [json.loads(l) for l in SRC.read_text(encoding="utf-8").splitlines() if l.strip()]
    out_rows = []
    for row in rows:
        msgs = [dict(m) for m in row["messages"]]
        msgs[-1]["content"] = clean_reply(msgs[-1]["content"])
        new_row = dict(row)
        new_row["messages"] = msgs
        out_rows.append(new_row)

    DST.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in out_rows) + "\n", encoding="utf-8")

    def stats(rs):
        avg = sum(len(r["messages"][-1]["content"]) for r in rs) / len(rs)
        has_assert = sum(1 for r in rs if "assert " in r["messages"][-1]["content"])
        has_main = sum(1 for r in rs if "__main__" in r["messages"][-1]["content"])
        return f"avg_chars={avg:.0f} | has_assert={has_assert} | has_main={has_main}"

    print(f"Before ({len(rows)} rows): {stats(rows)}")
    print(f"After  ({len(out_rows)} rows): {stats(out_rows)}")
    print(f"Saved clean dataset -> {DST}")


if __name__ == "__main__":
    main()
