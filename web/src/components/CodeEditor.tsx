"use client";

import Editor, { type OnChange } from "@monaco-editor/react";
import { toMonacoLanguage, type VfsFile } from "@/types/vfs";

interface CodeEditorProps {
  file: VfsFile;
  onChange: (path: string, content: string) => void;
}

export function CodeEditor({ file, onChange }: CodeEditorProps) {
  const handleChange: OnChange = (value) => {
    onChange(file.path, value ?? "");
  };

  return (
    <Editor
      path={file.path}
      language={toMonacoLanguage(file.language)}
      value={file.content}
      theme="vs-dark"
      saveViewState={true}
      onChange={handleChange}
      loading={
        <div className="flex h-full w-full items-center justify-center bg-[#1e1e1e] text-xs text-zinc-500">
          Loading Monaco editor…
        </div>
      }
      options={{
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 14,
        scrollBeyondLastLine: false,
        readOnly: Boolean(file.readOnly),
        padding: { top: 12, bottom: 12 },
      }}
    />
  );
}

export default CodeEditor;
