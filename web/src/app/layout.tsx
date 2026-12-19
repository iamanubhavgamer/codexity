import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Codexity — Browser IDE",
  description: "Dark-mode, browser-first multi-file IDE powered by Monaco Editor.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full bg-zinc-950 text-zinc-100">{children}</body>
    </html>
  );
}
