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
  { id: 3, title: "Try React + Vite in WebContainers", done: false },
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

Welcome to **Codexity** — a dark-mode, browser-first multi-file IDE.

## Starter Files

- \`main.cpp\` — C++ sample program (Cloud · OnlineCompiler)
- \`main.py\` — Python sample script (Browser · Pyodide or Cloud · OnlineCompiler)
- \`app.ts\` — TypeScript sample module
- \`README.md\` — This guide

## Workspace Features

- **In-Browser Python:** Runs via Pyodide Web Worker with non-blocking UI and a Stop button.
- **WebContainers:** Load the **React + Vite Starter** preset to run a full Node/Vite dev server in-browser with live preview.
- **Cloud Compilation:** C, C++, Java, Rust, Go, SQL, and Bash run via OnlineCompiler.io.
- **Persistence:** Changes save automatically under \`codexity_vfs_v1\` in \`localStorage\`.
`
  ),
};

export const REACT_VITE_STARTER: Record<string, VfsFile> = {
  "package.json": createStarterFile(
    "package.json",
    `{
  "name": "codexity-react-vite-starter",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite --host",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.3.4",
    "vite": "^6.0.0"
  }
}
`
  ),
  "vite.config.js": createStarterFile(
    "vite.config.js",
    `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
});
`
  ),
  "index.html": createStarterFile(
    "index.html",
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Codexity · React + Vite</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`
  ),
  "src/main.jsx": createStarterFile(
    "src/main.jsx",
    `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./index.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`
  ),
  "src/App.jsx": createStarterFile(
    "src/App.jsx",
    `import { useState } from "react";

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <main className="card">
      <span className="badge">WebContainer · Vite + React</span>
      <h1>Hello from Codexity</h1>
      <p>Edit <code>src/App.jsx</code> and save — Vite HMR updates live.</p>
      <button onClick={() => setCount((c) => c + 1)}>
        Count: {count}
      </button>
    </main>
  );
}
`
  ),
  "src/index.css": createStarterFile(
    "src/index.css",
    `:root {
  color-scheme: dark;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  background: #09090b;
  color: #f4f4f5;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
}

.card {
  width: 100%;
  max-width: 28rem;
  border: 1px solid #27272a;
  background: #18181b;
  border-radius: 1rem;
  padding: 2rem;
  text-align: center;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.4);
}

.badge {
  display: inline-block;
  font-size: 0.72rem;
  font-family: ui-monospace, monospace;
  color: #93c5fd;
  background: rgba(59, 130, 246, 0.15);
  border: 1px solid rgba(59, 130, 246, 0.35);
  border-radius: 999px;
  padding: 0.2rem 0.65rem;
  margin-bottom: 1rem;
}

h1 {
  margin: 0 0 0.5rem;
  font-size: 1.6rem;
}

p {
  margin: 0 0 1.5rem;
  font-size: 0.9rem;
  color: #a1a1aa;
}

button {
  cursor: pointer;
  border: none;
  border-radius: 0.5rem;
  padding: 0.65rem 1.25rem;
  font-size: 0.95rem;
  font-weight: 600;
  color: #ffffff;
  background: #10b981;
  transition: background 120ms ease;
}

button:hover {
  background: #059669;
}
`
  ),
};

export const DEFAULT_VFS = STARTER_PROJECT;
export const DEFAULT_ACTIVE_FILE = "app.ts";
export const REACT_VITE_ACTIVE_FILE = "src/App.jsx";

export type WorkspaceTemplateId = "polyglot" | "react-vite";

export const WORKSPACE_TEMPLATES: Record<
  WorkspaceTemplateId,
  {
    id: WorkspaceTemplateId;
    label: string;
    description: string;
    files: Record<string, VfsFile>;
    activeFile: string;
  }
> = {
  polyglot: {
    id: "polyglot",
    label: "Polyglot Starter",
    description: "C++, Python, TypeScript & README",
    files: STARTER_PROJECT,
    activeFile: DEFAULT_ACTIVE_FILE,
  },
  "react-vite": {
    id: "react-vite",
    label: "React + Vite Starter",
    description: "Multi-file WebContainer app with HMR",
    files: REACT_VITE_STARTER,
    activeFile: REACT_VITE_ACTIVE_FILE,
  },
};
