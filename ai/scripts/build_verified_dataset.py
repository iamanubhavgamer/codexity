import argparse
import ast
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]
WEB_ENV_PATH = ROOT_DIR.parent / "web" / ".env.local"
DEFAULT_OUT = ROOT_DIR / "data" / "codexity_verified.jsonl"

SYSTEM_PROMPT = (
    "You are Codexity-Coder, a precise software engineering and competitive programming assistant. "
    "Give a brief explanation, then provide the COMPLETE, runnable Python solution inside a single "
    "```python fenced code block with no placeholders."
)

FORBIDDEN_MODULES = {
    "os", "sys", "subprocess", "shutil", "socket", "http", "urllib",
    "pathlib", "ctypes", "multiprocessing", "threading", "importlib", "pickle",
}

# 20 high-signal DSA & Python tasks, each with strict hidden test harnesses
# and a realistic buggy starter snippet for generating real tracebacks.
PROBLEM_BANK = [
    {
        "id": "two_sum",
        "title": "Two Sum",
        "prompt": "Write `def two_sum(nums: list[int], target: int) -> list[int]:` returning the two distinct 0-based indices whose values sum to `target`, or `[]` if none exist. Must run in O(n) time.",
        "buggy": "def two_sum(nums, target):\n    seen = {}\n    for i, x in enumerate(nums):\n        seen[x] = i\n        if target - x in seen:\n            return [seen[target - x], i]\n    return []\n",
        "tests": """
assert sorted(two_sum([2, 7, 11, 15], 9)) == [0, 1]
assert sorted(two_sum([3, 2, 4], 6)) == [1, 2]
assert sorted(two_sum([3, 3], 6)) == [0, 1]
assert sorted(two_sum([-3, 4, 3, 90], 0)) == [0, 2]
assert two_sum([1, 2, 3], 10) == []
""",
    },
    {
        "id": "valid_parentheses",
        "title": "Valid Parentheses",
        "prompt": "Write `def is_valid(s: str) -> bool:` checking whether a string of `()[]{}` brackets is properly nested and closed.",
        "buggy": "def is_valid(s):\n    stack = []\n    pairs = {')': '(', ']': '[', '}': '{'}\n    for ch in s:\n        if ch in pairs:\n            if stack[-1] != pairs[ch]:\n                return False\n            stack.pop()\n        else:\n            stack.append(ch)\n    return True\n",
        "tests": """
assert is_valid("") is True
assert is_valid("()[]{}") is True
assert is_valid("([{}])") is True
assert is_valid("(]") is False
assert is_valid(")") is False
assert is_valid("(((") is False
""",
    },
    {
        "id": "binary_search_left",
        "title": "Lower Bound Binary Search",
        "prompt": "Write `def lower_bound(arr: list[int], target: int) -> int:` returning the smallest index `i` where `arr[i] >= target`, or `len(arr)` if all elements are smaller. Handle duplicates and empty lists in O(log n).",
        "buggy": "def lower_bound(arr, target):\n    lo, hi = 0, len(arr) - 1\n    while lo < hi:\n        mid = (lo + hi) // 2\n        if arr[mid] <= target:\n            lo = mid + 1\n        else:\n            hi = mid\n    return lo\n",
        "tests": """
assert lower_bound([], 5) == 0
assert lower_bound([1, 2, 2, 2, 5], 2) == 1
assert lower_bound([1, 3, 5], 0) == 0
assert lower_bound([1, 3, 5], 6) == 3
assert lower_bound([1, 3, 5], 4) == 2
""",
    },
    {
        "id": "kadane_max_subarray",
        "title": "Maximum Subarray Sum",
        "prompt": "Write `def max_subarray(nums: list[int]) -> int:` returning the maximum sum of any non-empty contiguous subarray (handles all-negative arrays).",
        "buggy": "def max_subarray(nums):\n    best = 0\n    curr = 0\n    for x in nums:\n        curr = max(0, curr + x)\n        best = max(best, curr)\n    return best\n",
        "tests": """
assert max_subarray([-2, 1, -3, 4, -1, 2, 1, -5, 4]) == 6
assert max_subarray([-5, -2, -8]) == -2
assert max_subarray([42]) == 42
assert max_subarray([0, -1, 0]) == 0
""",
    },
    {
        "id": "merge_intervals",
        "title": "Merge Overlapping Intervals",
        "prompt": "Write `def merge_intervals(intervals: list[list[int]]) -> list[list[int]]:` merging all overlapping `[start, end]` intervals and returning them sorted by start.",
        "buggy": "def merge_intervals(intervals):\n    intervals.sort()\n    res = [intervals[0]]\n    for s, e in intervals[1:]:\n        if s < res[-1][1]:\n            res[-1][1] = e\n        else:\n            res.append([s, e])\n    return res\n",
        "tests": """
assert merge_intervals([]) == []
assert merge_intervals([[1, 3], [2, 6], [8, 10], [15, 18]]) == [[1, 6], [8, 10], [15, 18]]
assert merge_intervals([[1, 4], [4, 5]]) == [[1, 5]]
assert merge_intervals([[1, 10], [2, 3], [4, 5]]) == [[1, 10]]
assert merge_intervals([[5, 6], [1, 2]]) == [[1, 2], [5, 6]]
""",
    },
    {
        "id": "longest_unique_substring",
        "title": "Longest Substring Without Repeating Characters",
        "prompt": "Write `def length_of_longest_substring(s: str) -> int:` returning the length of the longest substring without duplicate characters in O(n) time.",
        "buggy": "def length_of_longest_substring(s):\n    last = {}\n    left = best = 0\n    for i, ch in enumerate(s):\n        if ch in last:\n            left = last[ch] + 1\n        last[ch] = i\n        best = max(best, i - left + 1)\n    return best\n",
        "tests": """
assert length_of_longest_substring("") == 0
assert length_of_longest_substring("abcabcbb") == 3
assert length_of_longest_substring("bbbbb") == 1
assert length_of_longest_substring("abba") == 2
assert length_of_longest_substring("pwwkew") == 3
""",
    },
    {
        "id": "coin_change_min",
        "title": "Minimum Coins for Change",
        "prompt": "Write `def coin_change(coins: list[int], amount: int) -> int:` returning the fewest coins needed to make `amount`, or `-1` if impossible.",
        "buggy": "def coin_change(coins, amount):\n    coins.sort(reverse=True)\n    count = 0\n    for c in coins:\n        count += amount // c\n        amount %= c\n    return count if amount == 0 else -1\n",
        "tests": """
assert coin_change([1, 2, 5], 11) == 3
assert coin_change([1, 3, 4], 6) == 2
assert coin_change([2], 3) == -1
assert coin_change([1], 0) == 0
assert coin_change([], 5) == -1
""",
    },
    {
        "id": "topological_sort",
        "title": "Topological Sort with Cycle Detection",
        "prompt": "Write `def topo_sort(n: int, edges: list[tuple[int, int]]) -> list[int]:` for nodes `0..n-1` with directed edges `(u, v)` meaning `u` before `v`. Return any valid topological ordering, or `[]` if a cycle exists.",
        "buggy": "def topo_sort(n, edges):\n    adj = [[] for _ in range(n)]\n    indeg = [0] * n\n    for u, v in edges:\n        adj[u].append(v)\n        indeg[v] += 1\n    q = [i for i in range(n) if indeg[i] == 0]\n    res = []\n    while q:\n        u = q.pop()\n        res.append(u)\n        for v in adj[u]:\n            indeg[v] -= 1\n            if indeg[v] == 0:\n                q.append(v)\n    return res\n",
        "tests": """
def _valid(n, edges, order):
    if len(order) != n or set(order) != set(range(n)):
        return False
    pos = {node: i for i, node in enumerate(order)}
    return all(pos[u] < pos[v] for u, v in edges)

assert _valid(4, [(0, 1), (0, 2), (1, 3), (2, 3)], topo_sort(4, [(0, 1), (0, 2), (1, 3), (2, 3)]))
assert topo_sort(3, [(0, 1), (1, 2), (2, 0)]) == []
assert topo_sort(0, []) == []
assert _valid(3, [], topo_sort(3, []))
""",
    },
    {
        "id": "dijkstra_shortest",
        "title": "Dijkstra Shortest Path",
        "prompt": "Write `def shortest_path(n: int, edges: list[tuple[int, int, int]], src: int, dst: int) -> int:` on a directed graph with non-negative weights `(u, v, w)` for nodes `0..n-1`. Return the shortest distance from `src` to `dst`, or `-1` if unreachable.",
        "buggy": "import heapq\ndef shortest_path(n, edges, src, dst):\n    adj = [[] for _ in range(n)]\n    for u, v, w in edges:\n        adj[u].append((v, w))\n    pq = [(0, src)]\n    seen = set()\n    while pq:\n        d, u = heapq.heappop(pq)\n        if u == dst:\n            return d\n        seen.add(u)\n        for v, w in adj[u]:\n            if v not in seen:\n                heapq.heappush(pq, (d + w, v))\n    return 0\n",
        "tests": """
assert shortest_path(4, [(0, 1, 4), (0, 2, 1), (2, 1, 2), (1, 3, 1)], 0, 3) == 4
assert shortest_path(3, [(0, 1, 5)], 0, 2) == -1
assert shortest_path(2, [(0, 1, 10)], 0, 0) == 0
assert shortest_path(3, [(0, 1, 0), (1, 2, 0)], 0, 2) == 0
""",
    },
    {
        "id": "lru_cache_impl",
        "title": "LRU Cache",
        "prompt": "Implement class `LRUCache` with `__init__(self, capacity: int)`, `get(self, key: int) -> int` (returning `-1` if missing), and `put(self, key: int, value: int) -> None` in O(1) average time.",
        "buggy": "class LRUCache:\n    def __init__(self, capacity):\n        self.cap = capacity\n        self.data = {}\n    def get(self, key):\n        return self.data.get(key, -1)\n    def put(self, key, value):\n        if len(self.data) >= self.cap:\n            first = next(iter(self.data))\n            del self.data[first]\n        self.data[key] = value\n",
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
c.put(4, 40)
assert c.get(4) == 40
""",
    },
    {
        "id": "subarray_sum_k",
        "title": "Subarray Sum Equals K",
        "prompt": "Write `def subarray_sum(nums: list[int], k: int) -> int:` returning the total number of contiguous subarrays whose sum equals `k` (handles negatives and zeros) in O(n) time.",
        "buggy": "def subarray_sum(nums, k):\n    prefix = {0: 1}\n    s = count = 0\n    for x in nums:\n        s += x\n        prefix[s] = prefix.get(s, 0) + 1\n        count += prefix.get(s - k, 0)\n    return count\n",
        "tests": """
assert subarray_sum([1, 1, 1], 2) == 2
assert subarray_sum([1, 2, 3], 3) == 2
assert subarray_sum([0, 0, 0], 0) == 6
assert subarray_sum([1, -1, 0], 0) == 3
assert subarray_sum([], 0) == 0
""",
    },
    {
        "id": "daily_temperatures",
        "title": "Daily Temperatures (Monotonic Stack)",
        "prompt": "Write `def daily_temperatures(temps: list[int]) -> list[int]:` returning for each day how many days you must wait for a strictly warmer temperature (or `0` if none) in O(n) time.",
        "buggy": "def daily_temperatures(temps):\n    ans = [0] * len(temps)\n    st = []\n    for i, t in enumerate(temps):\n        while st and temps[st[-1]] <= t:\n            j = st.pop()\n            ans[j] = i - j\n        st.append(i)\n    return ans\n",
        "tests": """
assert daily_temperatures([73, 74, 75, 71, 69, 72, 76, 73]) == [1, 1, 4, 2, 1, 1, 0, 0]
assert daily_temperatures([30, 30, 30]) == [0, 0, 0]
assert daily_temperatures([90, 80, 70]) == [0, 0, 0]
assert daily_temperatures([]) == []
""",
    },
    {
        "id": "union_find_components",
        "title": "Connected Components with Disjoint Set Union",
        "prompt": "Write `def count_components(n: int, edges: list[tuple[int, int]]) -> int:` returning the number of connected components in an undirected graph with nodes `0..n-1`.",
        "buggy": "def count_components(n, edges):\n    parent = list(range(n))\n    def find(x):\n        while parent[x] != x:\n            x = parent[x]\n        return x\n    comp = n\n    for u, v in edges:\n        parent[find(u)] = find(v)\n        comp -= 1\n    return comp\n",
        "tests": """
assert count_components(5, [(0, 1), (1, 2), (3, 4)]) == 2
assert count_components(4, [(0, 1), (1, 2), (2, 0)]) == 2
assert count_components(3, []) == 3
assert count_components(0, []) == 0
""",
    },
    {
        "id": "kth_largest",
        "title": "K-th Largest Element",
        "prompt": "Write `def kth_largest(nums: list[int], k: int) -> int:` returning the k-th largest element (1-indexed, duplicates count separately) in O(n log k) time using a heap.",
        "buggy": "import heapq\ndef kth_largest(nums, k):\n    return heapq.nsmallest(k, nums)[-1]\n",
        "tests": """
assert kth_largest([3, 2, 1, 5, 6, 4], 2) == 5
assert kth_largest([3, 2, 3, 1, 2, 4, 5, 5, 6], 4) == 4
assert kth_largest([-1, -5, -2], 1) == -1
assert kth_largest([7], 1) == 7
""",
    },
    {
        "id": "edit_distance",
        "title": "Levenshtein Edit Distance",
        "prompt": "Write `def min_distance(word1: str, word2: str) -> int:` returning the minimum insert/delete/replace operations to convert `word1` into `word2`.",
        "buggy": "def min_distance(w1, w2):\n    m, n = len(w1), len(w2)\n    dp = [[0] * (n + 1) for _ in range(m + 1)]\n    for i in range(1, m + 1):\n        for j in range(1, n + 1):\n            if w1[i - 1] == w2[j - 1]:\n                dp[i][j] = dp[i - 1][j - 1]\n            else:\n                dp[i][j] = 1 + min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])\n    return dp[m][n]\n",
        "tests": """
assert min_distance("horse", "ros") == 3
assert min_distance("intention", "execution") == 5
assert min_distance("", "abc") == 3
assert min_distance("abc", "") == 3
assert min_distance("same", "same") == 0
""",
    },
    {
        "id": "group_anagrams",
        "title": "Group Anagrams",
        "prompt": "Write `def group_anagrams(strs: list[str]) -> list[list[str]]:` grouping strings that are anagrams of each other.",
        "buggy": "def group_anagrams(strs):\n    groups = {}\n    for s in strs:\n        key = set(s)\n        groups.setdefault(tuple(key), []).append(s)\n    return list(groups.values())\n",
        "tests": """
def _norm(groups):
    return sorted(sorted(g) for g in groups)

assert _norm(group_anagrams(["eat", "tea", "tan", "ate", "nat", "bat"])) == [["ate", "eat", "tea"], ["bat"], ["nat", "tan"]]
assert _norm(group_anagrams(["aab", "abb", "aba"])) == [["aab", "aba"], ["abb"]]
assert _norm(group_anagrams([""])) == [[""]]
assert _norm(group_anagrams([])) == []
""",
    },
    {
        "id": "product_except_self",
        "title": "Product of Array Except Self",
        "prompt": "Write `def product_except_self(nums: list[int]) -> list[int]:` without using division, handling zeros cleanly in O(n) time.",
        "buggy": "def product_except_self(nums):\n    total = 1\n    for x in nums:\n        total *= x\n    return [total // x for x in nums]\n",
        "tests": """
assert product_except_self([1, 2, 3, 4]) == [24, 12, 8, 6]
assert product_except_self([-1, 1, 0, -3, 3]) == [0, 0, 9, 0, 0]
assert product_except_self([0, 0]) == [0, 0]
assert product_except_self([5]) == [1]
""",
    },
    {
        "id": "number_of_islands",
        "title": "Number of Islands",
        "prompt": "Write `def num_islands(grid: list[list[str]]) -> int:` counting 4-directionally connected `'1'` islands without mutating the caller's input grid.",
        "buggy": "def num_islands(grid):\n    rows, cols = len(grid), len(grid[0])\n    count = 0\n    for r in range(rows):\n        for c in range(cols):\n            if grid[r][c] == '1':\n                count += 1\n                grid[r][c] = '0'\n    return count\n",
        "tests": """
g1 = [['1','1','0','0'],['1','1','0','0'],['0','0','1','0'],['0','0','0','1']]
snap = [row[:] for row in g1]
assert num_islands(g1) == 3
assert g1 == snap
assert num_islands([]) == 0
assert num_islands([['0', '0']]) == 0
""",
    },
    {
        "id": "search_rotated_sorted",
        "title": "Search in Rotated Sorted Array",
        "prompt": "Write `def search_rotated(nums: list[int], target: int) -> int:` finding `target` in a rotated sorted array of distinct integers in O(log n) time, or `-1` if absent.",
        "buggy": "def search_rotated(nums, target):\n    lo, hi = 0, len(nums) - 1\n    while lo <= hi:\n        mid = (lo + hi) // 2\n        if nums[mid] == target:\n            return mid\n        if nums[lo] < nums[mid]:\n            if nums[lo] <= target < nums[mid]:\n                hi = mid - 1\n            else:\n                lo = mid + 1\n        else:\n            if nums[mid] < target <= nums[hi]:\n                lo = mid + 1\n            else:\n                hi = mid - 1\n    return -1\n",
        "tests": """
assert search_rotated([4, 5, 6, 7, 0, 1, 2], 0) == 4
assert search_rotated([4, 5, 6, 7, 0, 1, 2], 3) == -1
assert search_rotated([3, 1], 1) == 1
assert search_rotated([1], 1) == 0
assert search_rotated([], 5) == -1
""",
    },
    {
        "id": "trie_prefix_tree",
        "title": "Prefix Trie",
        "prompt": "Implement class `Trie` with `insert(self, word: str) -> None`, `search(self, word: str) -> bool`, and `starts_with(self, prefix: str) -> bool`.",
        "buggy": "class Trie:\n    def __init__(self):\n        self.words = set()\n    def insert(self, word):\n        self.words.add(word)\n    def search(self, word):\n        return any(w.startswith(word) for w in self.words)\n    def starts_with(self, prefix):\n        return prefix in self.words\n",
        "tests": """
t = Trie()
t.insert("apple")
assert t.search("apple") is True
assert t.search("app") is False
assert t.starts_with("app") is True
t.insert("app")
assert t.search("app") is True
assert t.search("") is False
assert t.starts_with("") is True
""",
    },
]


def load_env_file(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.exists():
        return env
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def strip_thinking(text: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    idx = cleaned.lower().find("<think>")
    if idx != -1:
        cleaned = cleaned[:idx]
    return cleaned.strip()


def extract_python_code(text: str) -> str | None:
    blocks = re.findall(r"```(?:python|py)?\s*\n([\s\S]*?)```", text, flags=re.IGNORECASE)
    if not blocks:
        return None
    # Prefer the longest code block (avoids tiny inline snippets)
    return max(blocks, key=len).strip()


def is_code_safe(code: str) -> tuple[bool, str]:
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return False, f"SyntaxError: {exc}"

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in FORBIDDEN_MODULES:
                    return False, f"Forbidden import: {top}"
        elif isinstance(node, ast.ImportFrom):
            top = (node.module or "").split(".")[0]
            if top in FORBIDDEN_MODULES:
                return False, f"Forbidden import: {top}"
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in {"open", "eval", "exec", "__import__", "compile"}:
                return False, f"Forbidden builtin call: {node.func.id}"
    return True, ""


def verify_code(code: str, tests: str, timeout_s: float = 3.0) -> tuple[bool, str]:
    safe, reason = is_code_safe(code)
    if not safe:
        return False, reason

    harness = f"{code}\n\n# --- HIDDEN VERIFICATION TESTS ---\n{tests.strip()}\nprint('__ALL_TESTS_PASSED__')\n"
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as tmp:
        tmp.write(harness)
        tmp_path = Path(tmp.name)

    try:
        proc = subprocess.run(
            [sys.executable, "-I", str(tmp_path)],
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
        if proc.returncode == 0 and "__ALL_TESTS_PASSED__" in proc.stdout:
            return True, ""
        err = (proc.stderr or proc.stdout or f"Exit code {proc.returncode}").strip()
        # Strip temp filename noise for cleaner training tracebacks
        err = err.replace(str(tmp_path), "solution.py")
        return False, err[-1200:]
    except subprocess.TimeoutExpired:
        return False, f"TimeoutError: execution exceeded {timeout_s:.1f}s (likely infinite loop or non-optimal complexity)."
    finally:
        tmp_path.unlink(missing_ok=True)


def call_teacher(provider: str, model: str, user_prompt: str, api_key: str) -> str:
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt},
    ]

    if provider == "ollama":
        url = os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/") + "/api/chat"
        payload = {
            "model": model,
            "messages": messages,
            "stream": False,
            "options": {"temperature": 0.2},
        }
        headers = {"Content-Type": "application/json"}
    elif provider == "groq":
        url = "https://api.groq.com/openai/v1/chat/completions"
        payload = {"model": model, "messages": messages, "temperature": 0.2}
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "Codexity-DataGen/1.0",
        }
    else:
        url = "https://openrouter.ai/api/v1/chat/completions"
        payload = {"model": model, "messages": messages, "temperature": 0.2}
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "HTTP-Referer": "https://codexity.vercel.app",
            "X-Title": "Codexity-DataGen",
        }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    data = None
    for backoff_try in range(1, 5):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and backoff_try < 4:
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                wait_s = float(retry_after) if retry_after and retry_after.replace(".", "", 1).isdigit() else 12.0 * backoff_try
                print(f"  ⏳ HTTP 429 rate limit — waiting {wait_s:.0f}s before retry {backoff_try}/3...")
                time.sleep(wait_s)
                continue
            raise

    if provider == "ollama":
        raw = data.get("message", {}).get("content", "")
    else:
        raw = data["choices"][0]["message"].get("content", "")
    return strip_thinking(raw)


def load_existing_keys(path: Path) -> set[str]:
    done: set[str] = set()
    if not path.exists():
        return done
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            if "sample_key" in row:
                done.add(row["sample_key"])
        except json.JSONDecodeError:
            continue
    return done


def append_row(path: Path, row: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def main():
    parser = argparse.ArgumentParser(description="Build execution-verified training data for Codexity-Coder.")
    parser.add_argument("--provider", choices=["ollama", "groq", "openrouter"], default="ollama")
    parser.add_argument("--model", default=None, help="Override teacher model name")
    parser.add_argument("--limit", type=int, default=5, help="Max problems to process in this run (max 20)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--max-retries", type=int, default=2)
    args = parser.parse_args()

    default_models = {
        "ollama": "qwen3:8b",
        "groq": "openai/gpt-oss-120b",
        "openrouter": "openrouter/free",
    }
    model = args.model or default_models[args.provider]

    env_file = load_env_file(WEB_ENV_PATH)
    api_key = ""
    if args.provider == "groq":
        api_key = os.environ.get("GROQ_API_KEY") or env_file.get("GROQ_API_KEY", "")
    elif args.provider == "openrouter":
        api_key = os.environ.get("OPENROUTER_API_KEY") or env_file.get("OPENROUTER_API_KEY", "")
    if args.provider != "ollama" and not api_key:
        raise SystemExit(f"Missing API key for {args.provider}. Set it in web/.env.local or environment.")

    done_keys = load_existing_keys(args.out)
    selected = PROBLEM_BANK[: args.limit]
    stats = {"solve_pass": 0, "solve_fail": 0, "debug_pass": 0, "debug_fail": 0, "skipped": 0}

    print(f"=== Codexity Execution-Verified Dataset Builder ===")
    print(f"Teacher: {args.provider} ({model}) | Output: {args.out}")
    print(f"Processing {len(selected)} problems (already verified rows: {len(done_keys)})\n")

    for idx, prob in enumerate(selected, 1):
        pid = prob["id"]
        print(f"[{idx}/{len(selected)}] {prob['title']} ({pid})")

        # --- Task 1: Problem -> Execution-Verified Solution ---
        solve_key = f"{pid}::solve"
        if solve_key in done_keys:
            stats["skipped"] += 1
            print("  • solve: already verified (skipping)")
        else:
            last_err = ""
            passed = False
            for attempt in range(1, args.max_retries + 1):
                prompt = prob["prompt"]
                if last_err:
                    prompt += f"\n\nYour previous attempt failed verification with:\n```text\n{last_err}\n```\nFix the bug and return the complete corrected code."
                t0 = time.perf_counter()
                try:
                    answer = call_teacher(args.provider, model, prompt, api_key)
                except (urllib.error.URLError, TimeoutError, KeyError) as exc:
                    print(f"  ! teacher error on attempt {attempt}: {exc}")
                    time.sleep(2)
                    continue
                dt = time.perf_counter() - t0
                code = extract_python_code(answer)
                if not code:
                    last_err = "No ```python code block found."
                    print(f"  ✗ solve attempt {attempt} ({dt:.1f}s): missing code block")
                    continue

                ok, err = verify_code(code, prob["tests"])
                if ok:
                    append_row(
                        args.out,
                        {
                            "sample_key": solve_key,
                            "task_type": "solve",
                            "problem_id": pid,
                            "teacher": f"{args.provider}:{model}",
                            "attempts": attempt,
                            "messages": [
                                {"role": "system", "content": SYSTEM_PROMPT},
                                {"role": "user", "content": prob["prompt"]},
                                {"role": "assistant", "content": answer},
                            ],
                        },
                    )
                    done_keys.add(solve_key)
                    stats["solve_pass"] += 1
                    passed = True
                    print(f"  ✓ solve PASSED on attempt {attempt} ({dt:.1f}s)")
                    break
                else:
                    last_err = err
                    print(f"  ✗ solve attempt {attempt} ({dt:.1f}s) REJECTED -> {err.splitlines()[-1][:90]}")
            if not passed:
                stats["solve_fail"] += 1

        # --- Task 2: Real Buggy Code + Captured Traceback -> Verified Fix ---
        debug_key = f"{pid}::debug_fix"
        if debug_key in done_keys:
            stats["skipped"] += 1
            print("  • debug_fix: already verified (skipping)")
        else:
            bug_ok, real_traceback = verify_code(prob["buggy"], prob["tests"])
            if bug_ok:
                print("  ! buggy starter unexpectedly passed tests; skipping debug_fix")
            else:
                debug_user_prompt = (
                    f"Fix the bug in this Python solution for **{prob['title']}**.\n\n"
                    f"Requirement: {prob['prompt']}\n\n"
                    f"Buggy code (`solution.py`):\n```python\n{prob['buggy'].strip()}\n```\n\n"
                    f"Captured execution error:\n```text\n{real_traceback}\n```\n\n"
                    f"Briefly diagnose the root cause, then return the complete corrected file."
                )
                passed = False
                last_debug_err = ""
                for attempt in range(1, args.max_retries + 1):
                    req_prompt = debug_user_prompt
                    if last_debug_err:
                        req_prompt += (
                            f"\n\nYour previous fix attempt still failed verification with:\n"
                            f"```text\n{last_debug_err}\n```\n"
                            f"Carefully re-check all edge cases (empty inputs, all-negative numbers, bounds) and return the complete fixed code."
                        )
                    t0 = time.perf_counter()
                    try:
                        answer = call_teacher(args.provider, model, req_prompt, api_key)
                    except (urllib.error.URLError, TimeoutError, KeyError) as exc:
                        print(f"  ! teacher error on debug attempt {attempt}: {exc}")
                        time.sleep(2)
                        continue
                    dt = time.perf_counter() - t0
                    code = extract_python_code(answer)
                    if not code:
                        last_debug_err = "No ```python code block found."
                        print(f"  ✗ debug_fix attempt {attempt} ({dt:.1f}s): missing code block")
                        continue
                    ok, err = verify_code(code, prob["tests"])
                    if ok:
                        append_row(
                            args.out,
                            {
                                "sample_key": debug_key,
                                "task_type": "debug_fix",
                                "problem_id": pid,
                                "teacher": f"{args.provider}:{model}",
                                "attempts": attempt,
                                "messages": [
                                    {"role": "system", "content": SYSTEM_PROMPT},
                                    {"role": "user", "content": debug_user_prompt},
                                    {"role": "assistant", "content": answer},
                                ],
                            },
                        )
                        done_keys.add(debug_key)
                        stats["debug_pass"] += 1
                        passed = True
                        print(f"  ✓ debug_fix PASSED on attempt {attempt} ({dt:.1f}s)")
                        break
                    else:
                        last_debug_err = err
                        print(f"  ✗ debug_fix attempt {attempt} ({dt:.1f}s) REJECTED -> {err.splitlines()[-1][:90]}")
                if not passed:
                    stats["debug_fail"] += 1

        # Gentle pacing when calling cloud free tiers
        if args.provider != "ollama":
            time.sleep(4.0)

    print("\n=== Verification Summary ===")
    print(json.dumps(stats, indent=2))
    print(f"Total verified training rows in {args.out}: {len(done_keys)}")


if __name__ == "__main__":
    main()
