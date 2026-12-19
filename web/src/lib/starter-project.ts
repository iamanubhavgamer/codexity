import { languageFromPath, type VfsFile } from "@/types/vfs";

function createStarterFile(path: string, content: string): VfsFile {
  return {
    path,
    language: languageFromPath(path),
    content,
    version: 1,
    updatedAt: 0, // Deterministic for SSR + first client render
  };
}

export const STARTER_PROJECT: Record<string, VfsFile> = {
  "main.cpp": createStarterFile(
    "main.cpp",
    `#include <iostream>
#include <vector>
#include <numeric>

int main() {
    std::vector<int> values = {1, 2, 3, 4, 5};
    int sum = std::accumulate(values.begin(), values.end(), 0);

    std::cout << "Hello from Codexity (C++)!" << std::endl;
    std::cout << "Sum of 1..5 = " << sum << std::endl;
    return 0;
}
`
  ),
  "main.py": createStarterFile(
    "main.py",
    `def greet(name: str) -> str:
    return f"Hello from Codexity, {name}!"


def fibonacci(n: int) -> list[int]:
    seq = [0, 1]
    while len(seq) < n:
        seq.append(seq[-1] + seq[-2])
    return seq[:n]


if __name__ == "__main__":
    print(greet("developer"))
    print("First 8 Fibonacci numbers:", fibonacci(8))
`
  ),
  "app.ts": createStarterFile(
    "app.ts",
    `interface Task {
  id: number;
  title: string;
  done: boolean;
}

const tasks: Task[] = [
  { id: 1, title: "Explore the virtual file system", done: true },
  { id: 2, title: "Edit files with Monaco Editor", done: false },
  { id: 3, title: "Hook up WebContainers & Pyodide", done: false },
];

function summarize(items: Task[]): string {
  const completed = items.filter((item) => item.done).length;
  return \`\${completed}/\${items.length} tasks completed\`;
}

console.log("Codexity TypeScript workspace ready.");
console.log(summarize(tasks));
`
  ),
  "README.md": createStarterFile(
    "README.md",
    `# Codexity Workspace

Welcome to **Codexity v0.1** — a dark-mode, browser-first multi-file IDE.

## Starter Files

- \`main.cpp\` — C++ sample program
- \`main.py\` — Python sample script
- \`app.ts\` — TypeScript sample module
- \`README.md\` — This guide

## Workspace Features

- **Virtual File System (VFS):** Create, edit, switch between, and delete files.
- **Persistence:** Changes are automatically saved under \`codexity_vfs_v1\` in \`localStorage\`.
- **Monaco Editor:** Syntax highlighting, view-state persistence per file, and dark theme.
- **Execution (Coming Next):** Code runs via WebContainers, Pyodide, or the isolated judge per \`ARCHITECTURE.md\`.
`
  ),
};

export const DEFAULT_VFS = STARTER_PROJECT;
export const DEFAULT_ACTIVE_FILE = "app.ts";
