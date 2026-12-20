import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Codexity — AI Cloud IDE & DSA Judge",
  description:
    "Multi-file AI coding IDE with 46-language cloud execution, in-browser Pyodide & WebContainers, Mermaid architecture diagrams, and competitive programming DSA judge.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full bg-zinc-950 text-zinc-100">{children}</body>
    </html>
  );
}
