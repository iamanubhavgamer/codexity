import argparse
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
REPORT_PATH = Path(__file__).resolve().parents[1] / "data" / "eval_report.json"

SYSTEM_PROMPT = (
    "You are Codexity-Coder, a precise software engineering and competitive programming assistant. "
    "Give a brief explanation, then provide the COMPLETE, runnable Python solution inside a single "
    "```python fenced code block with no placeholders."
)

BENCHMARK = [
    # --- 5 UNSEEN SOLVE PROBLEMS ---
    {
        "id": "trap_rain_water",
        "kind": "solve",
        "prompt": "Write a Python function `def trap(height: list[int]) -> int:` that computes how much rainwater can be trapped after raining in O(n) time and O(1) extra space.",
        "tests": """
assert trap([]) == 0
assert trap([0,1,0,2,1,0,1,3,2,1,2,1]) == 6
assert trap([4,2,0,3,2,5]) == 9
assert trap([3,3,3]) == 0
assert trap([5,1]) == 0
""",
    },
    {
        "id": "group_anagrams",
        "kind": "solve",
        "prompt": "Write a Python function `def group_anagrams(words: list[str]) -> list[list[str]]:` that groups anagrams together. Order of groups or words inside groups does not matter.",
        "tests": """
norm = lambda gs: sorted(sorted(g) for g in gs)
assert norm(group_anagrams(["eat","tea","tan","ate","nat","bat"])) == [["ate","eat","tea"],["bat"],["nat","tan"]]
assert norm(group_anagrams([""])) == [[""]]
assert norm(group_anagrams([])) == []
assert norm(group_anagrams(["a","a"])) == [["a","a"]]
""",
    },
    {
        "id": "longest_consecutive",
        "kind": "solve",
        "prompt": "Write a Python function `def longest_consecutive(nums: list[int]) -> int:` that returns the length of the longest consecutive elements sequence in O(n) time.",
        "tests": """
assert longest_consecutive([100,4,200,1,3,2]) == 4
assert longest_consecutive([0,3,7,2,5,8,4,6,0,1]) == 9
assert longest_consecutive([]) == 0
assert longest_consecutive([1,2,0,1]) == 3
assert longest_consecutive([-3,-2,-1,10]) == 3
""",
    },
    {
        "id": "product_except_self",
        "kind": "solve",
        "prompt": "Write a Python function `def product_except_self(nums: list[int]) -> list[int]:` that returns an array where each element is the product of all elements except `nums[i]`, without using division, in O(n) time.",
        "tests": """
assert product_except_self([1,2,3,4]) == [24,12,8,6]
assert product_except_self([-1,1,0,-3,3]) == [0,0,9,0,0]
assert product_except_self([0,0]) == [0,0]
assert product_except_self([5,2]) == [2,5]
""",
    },
    {
        "id": "min_meeting_rooms",
        "kind": "solve",
        "prompt": "Write a Python function `def min_meeting_rooms(intervals: list[list[int]]) -> int:` that returns the minimum number of conference rooms required. If one meeting ends at time `t` and another starts at `t`, they can reuse the same room.",
        "tests": """
assert min_meeting_rooms([]) == 0
assert min_meeting_rooms([[0,30],[5,10],[15,20]]) == 2
assert min_meeting_rooms([[7,10],[2,4]]) == 1
assert min_meeting_rooms([[0,5],[5,10],[10,15]]) == 1
assert min_meeting_rooms([[1,5],[2,6],[3,7]]) == 3
""",
    },
    # --- 5 UNSEEN DEBUG_FIX PROBLEMS ---
    {
        "id": "debug_is_palindrome",
        "kind": "debug_fix",
        "prompt": (
            "Fix the bug in this Python function that checks whether a string is a palindrome considering only alphanumeric characters and ignoring case:\n"
            "```python\n"
            "def is_palindrome(s: str) -> bool:\n"
            "    cleaned = ''.join(ch.lower() for ch in s if ch.isalpha())\n"
            "    return cleaned == cleaned[::-1]\n"
            "```\n"
            "Error: `is_palindrome('0P')` returned `True` instead of `False`."
        ),
        "tests": """
assert is_palindrome("A man, a plan, a canal: Panama") is True
assert is_palindrome("race a car") is False
assert is_palindrome(" ") is True
assert is_palindrome("0P") is False
assert is_palindrome("12321") is True
""",
    },
    {
        "id": "debug_spiral_order",
        "kind": "debug_fix",
        "prompt": (
            "Fix the bug in this Python function that returns all elements of a 2D matrix in spiral order:\n"
            "```python\n"
            "def spiral_order(matrix: list[list[int]]) -> list[int]:\n"
            "    if not matrix or not matrix[0]:\n"
            "        return []\n"
            "    res = []\n"
            "    top, bottom = 0, len(matrix) - 1\n"
            "    left, right = 0, len(matrix[0]) - 1\n"
            "    while top <= bottom and left <= right:\n"
            "        for c in range(left, right + 1):\n"
            "            res.append(matrix[top][c])\n"
            "        top += 1\n"
            "        for r in range(top, bottom + 1):\n"
            "            res.append(matrix[r][right])\n"
            "        right -= 1\n"
            "        for c in range(right, left - 1, -1):\n"
            "            res.append(matrix[bottom][c])\n"
            "        bottom -= 1\n"
            "        for r in range(bottom, top - 1, -1):\n"
            "            res.append(matrix[r][left])\n"
            "        left += 1\n"
            "    return res\n"
            "```\n"
            "Error: `spiral_order([[1, 2, 3]])` returned `[1, 2, 3, 2, 1]` instead of `[1, 2, 3]`."
        ),
        "tests": """
assert spiral_order([[1,2,3],[4,5,6],[7,8,9]]) == [1,2,3,6,9,8,7,4,5]
assert spiral_order([[1,2,3,4],[5,6,7,8],[9,10,11,12]]) == [1,2,3,4,8,12,11,10,9,5,6,7]
assert spiral_order([[1,2,3]]) == [1,2,3]
assert spiral_order([[1],[2],[3]]) == [1,2,3]
assert spiral_order([]) == []
""",
    },
    {
        "id": "debug_coin_change",
        "kind": "debug_fix",
        "prompt": (
            "Fix the bug in this Python function that returns the fewest number of coins needed to make `amount` (or `-1` if impossible):\n"
            "```python\n"
            "def coin_change(coins: list[int], amount: int) -> int:\n"
            "    coins.sort(reverse=True)\n"
            "    count = 0\n"
            "    for c in coins:\n"
            "        while amount >= c:\n"
            "            amount -= c\n"
            "            count += 1\n"
            "    return count if amount == 0 else -1\n"
            "```\n"
            "Error: `coin_change([1, 3, 4], 6)` returned `3` instead of `2`."
        ),
        "tests": """
assert coin_change([1,3,4], 6) == 2
assert coin_change([1,2,5], 11) == 3
assert coin_change([2], 3) == -1
assert coin_change([1], 0) == 0
""",
    },
    {
        "id": "debug_rotated_min",
        "kind": "debug_fix",
        "prompt": (
            "Fix the bug in this O(log n) Python function that finds the minimum element in a rotated sorted array with unique elements:\n"
            "```python\n"
            "def find_min(nums: list[int]) -> int:\n"
            "    left, right = 0, len(nums) - 1\n"
            "    while left < right:\n"
            "        mid = (left + right) // 2\n"
            "        if nums[mid] > nums[0]:\n"
            "            left = mid + 1\n"
            "        else:\n"
            "            right = mid\n"
            "    return nums[left]\n"
            "```\n"
            "Error: `find_min([1, 2, 3, 4, 5])` returned `5` instead of `1`."
        ),
        "tests": """
assert find_min([3,4,5,1,2]) == 1
assert find_min([4,5,6,7,0,1,2]) == 0
assert find_min([1,2,3,4,5]) == 1
assert find_min([2,1]) == 1
assert find_min([42]) == 42
""",
    },
    {
        "id": "debug_lru_cache",
        "kind": "debug_fix",
        "prompt": (
            "Fix the bug in this O(1) `LRUCache` implementation:\n"
            "```python\n"
            "from collections import OrderedDict\n\n"
            "class LRUCache:\n"
            "    def __init__(self, capacity: int):\n"
            "        self.cap = capacity\n"
            "        self.cache = OrderedDict()\n\n"
            "    def get(self, key: int) -> int:\n"
            "        return self.cache.get(key, -1)\n\n"
            "    def put(self, key: int, value: int) -> None:\n"
            "        self.cache[key] = value\n"
            "        if len(self.cache) > self.cap:\n"
            "            self.cache.popitem(last=False)\n"
            "```\n"
            "Error: `get(key)` and updating an existing `key` in `put()` fail to mark the key as most recently used."
        ),
        "tests": """
c = LRUCache(2)
c.put(1, 1)
c.put(2, 2)
assert c.get(1) == 1
c.put(3, 3)
assert c.get(2) == -1
c.put(4, 4)
assert c.get(1) == -1
assert c.get(3) == 3
assert c.get(4) == 4

c2 = LRUCache(2)
c2.put(1, 1)
c2.put(2, 2)
c2.put(1, 10)
c2.put(3, 3)
assert c2.get(1) == 10
assert c2.get(2) == -1
""",
    },
]


def query_ollama(model: str, prompt: str) -> tuple[str, float]:
    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        "options": {"temperature": 0.0, "num_predict": 1024},
    }
    req = urllib.request.Request(
        OLLAMA_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    dt = time.perf_counter() - t0
    return data["message"]["content"], dt


def extract_python_code(text: str) -> str:
    blocks = re.findall(r"```(?:python|py)?\s*\n([\s\S]*?)```", text, flags=re.IGNORECASE)
    if not blocks:
        return ""
    return max(blocks, key=len).strip()


def run_tests(code: str, tests: str) -> tuple[bool, str]:
    if not code:
        return False, "No ```python block found"
    script = f"{code}\n\n{tests}\n"
    try:
        proc = subprocess.run(
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0:
            return True, "PASS"
        err_line = (proc.stderr or proc.stdout).strip().splitlines()[-1] if (proc.stderr or proc.stdout).strip() else "RuntimeError"
        return False, err_line[:80]
    except subprocess.TimeoutExpired:
        return False, "TimeoutError (>5s)"


def evaluate_model(model: str) -> dict:
    print(f"\n=== Evaluating: {model} ===")
    results = []
    for i, item in enumerate(BENCHMARK, 1):
        reply, dt = query_ollama(model, item["prompt"])
        code = extract_python_code(reply)
        ok, msg = run_tests(code, item["tests"])
        mark = "✓" if ok else "✗"
        print(f"  [{i:2d}/{len(BENCHMARK)}] {mark} {item['id']:22s} ({item['kind']:9s}) | {dt:4.2f}s | {msg}")
        results.append({
            "id": item["id"],
            "kind": item["kind"],
            "passed": ok,
            "latency_s": round(dt, 2),
            "detail": msg,
        })
    solve_pass = sum(1 for r in results if r["kind"] == "solve" and r["passed"])
    debug_pass = sum(1 for r in results if r["kind"] == "debug_fix" and r["passed"])
    total_pass = solve_pass + debug_pass
    avg_lat = sum(r["latency_s"] for r in results) / len(results)
    return {
        "model": model,
        "pass_at_1": f"{total_pass}/{len(results)} ({100*total_pass/len(results):.0f}%)",
        "solve": f"{solve_pass}/5",
        "debug_fix": f"{debug_pass}/5",
        "avg_latency_s": round(avg_lat, 2),
        "details": results,
    }


def main():
    parser = argparse.ArgumentParser(description="Benchmark Codexity-Coder vs base model on unseen Pass@1 tasks.")
    parser.add_argument("--models", nargs="+", default=["qwen2.5-coder:1.5b", "codexity-coder"])
    args = parser.parse_args()

    summaries = [evaluate_model(m) for m in args.models]

    print("\n" + "=" * 72)
    print(f"{'Model':24s} | {'Pass@1':13s} | {'Solve':7s} | {'Debug':7s} | {'Avg Lat':7s}")
    print("-" * 72)
    for s in summaries:
        print(f"{s['model']:24s} | {s['pass_at_1']:13s} | {s['solve']:7s} | {s['debug_fix']:7s} | {s['avg_latency_s']:5.2f}s")
    print("=" * 72)

    REPORT_PATH.write_text(json.dumps(summaries, indent=2), encoding="utf-8")
    print(f"Saved full report to: {REPORT_PATH}")


if __name__ == "__main__":
    main()
