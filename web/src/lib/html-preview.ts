import { normalizePath, type VfsMap, type VfsPath } from "@/types/vfs";

export const PREVIEW_CONSOLE_SOURCE = "codexity-preview-console";

export type PreviewConsoleLevel = "log" | "info" | "warn" | "error" | "clear";

export interface PreviewConsoleMessage {
  source: typeof PREVIEW_CONSOLE_SOURCE;
  level: PreviewConsoleLevel;
  message: string;
  timestamp: number;
}

function getDirName(path: VfsPath): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function resolveRelativePath(baseDir: string, href: string): VfsPath | null {
  const cleaned = href.split(/[?#]/)[0]?.trim() ?? "";
  if (!cleaned || /^(?:https?:|data:|blob:|\/\/|#)/i.test(cleaned)) {
    return null;
  }

  const candidate =
    baseDir && !cleaned.startsWith("/") ? `${baseDir}/${cleaned}` : cleaned;
  return normalizePath(candidate);
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function buildConsoleBridgeScript(): string {
  const safeSource = JSON.stringify(PREVIEW_CONSOLE_SOURCE);
  return `<script data-codexity-bridge="true">
(function () {
  var SOURCE = ${safeSource};

  function formatArg(val, seen) {
    if (val === null) return "null";
    if (val === undefined) return "undefined";
    if (typeof val === "string") return val;
    if (typeof val === "number" || typeof val === "boolean" || typeof val === "bigint") {
      return String(val);
    }
    if (val instanceof Error) {
      return val.stack || (val.name + ": " + val.message);
    }
    if (typeof val === "function") {
      return "[Function " + (val.name || "anonymous") + "]";
    }
    if (typeof Node !== "undefined" && val instanceof Node) {
      return "<" + (val.nodeName || "node").toLowerCase() + ">";
    }
    try {
      seen = seen || new WeakSet();
      return JSON.stringify(val, function (_k, v) {
        if (typeof v === "object" && v !== null) {
          if (seen.has(v)) return "[Circular]";
          seen.add(v);
        }
        return v;
      }, 2);
    } catch (_err) {
      return String(val);
    }
  }

  function post(level, args) {
    try {
      var message = args.map(function (a) { return formatArg(a); }).join(" ");
      window.parent.postMessage(
        { source: SOURCE, level: level, message: message, timestamp: Date.now() },
        "*"
      );
    } catch (_err) {}
  }

  ["log", "info", "warn", "error"].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      post(level, args);
      if (typeof original === "function") {
        original.apply(console, args);
      }
    };
  });

  var originalClear = console.clear;
  console.clear = function () {
    post("clear", []);
    if (typeof originalClear === "function") {
      originalClear.apply(console);
    }
  };

  window.addEventListener("error", function (event) {
    var loc = event.lineno
      ? " (line " + event.lineno + (event.colno ? ":" + event.colno : "") + ")"
      : "";
    var detail = event.error
      ? formatArg(event.error)
      : (event.message || "Script error") + loc;
    post("error", [detail]);
  });

  window.addEventListener("unhandledrejection", function (event) {
    post("error", ["Unhandled Promise Rejection:", event.reason]);
  });
})();
</script>`;
}

/**
 * Picks the best HTML entry point in the VFS for live preview:
 * 1. Explicit preferred/active `.html` file
 * 2. Sibling `index.html` in the active file's folder
 * 3. Root `index.html`
 * 4. First `.html`/`.htm` file alphabetically
 */
export function findPreviewHtmlEntry(
  vfs: VfsMap,
  preferredPath?: VfsPath | null
): VfsPath | null {
  if (preferredPath && vfs[preferredPath] && /\.html?$/i.test(preferredPath)) {
    return preferredPath;
  }

  if (preferredPath) {
    const dir = getDirName(preferredPath);
    const siblingIndex = dir ? normalizePath(`${dir}/index.html`) : "index.html";
    if (siblingIndex && vfs[siblingIndex]) return siblingIndex;
  }

  if (vfs["index.html"]) return "index.html";

  const htmlPaths = Object.keys(vfs)
    .filter((p) => /\.html?$/i.test(p))
    .sort((a, b) => a.localeCompare(b));

  return htmlPaths[0] ?? null;
}

/**
 * Builds a self-contained HTML srcDoc string by inlining matching or sibling
 * `.css` and `.js` files from the VFS, plus a sandbox-safe console/error bridge.
 * Intended strictly for rendering inside `<iframe sandbox="allow-scripts" srcDoc={...} />`
 * (no `allow-same-origin`).
 */
export function buildHtmlPreview(htmlPath: VfsPath, vfs: VfsMap): string {
  const htmlFile = vfs[htmlPath];
  if (!htmlFile) return "";

  const baseDir = getDirName(htmlPath);
  const injectedPaths = new Set<VfsPath>();
  let doc = htmlFile.content;

  // Replace relative <link rel="stylesheet" href="..."> tags with inline <style>.
  doc = doc.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>|<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*\/?>/gi,
    (match, hrefA?: string, hrefB?: string) => {
      const target = resolveRelativePath(baseDir, hrefA ?? hrefB ?? "");
      if (!target || !vfs[target]) return match;
      injectedPaths.add(target);
      return `<style data-vfs-path="${target}">\n${escapeInlineStyle(vfs[target].content)}\n</style>`;
    }
  );

  // Replace relative <script src="..."></script> tags with inline <script>.
  doc = doc.replace(
    /<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (match, before: string, src: string, after: string) => {
      const target = resolveRelativePath(baseDir, src);
      if (!target || !vfs[target]) return match;
      injectedPaths.add(target);
      const attrs = `${before} ${after}`.trim();
      const attrString = attrs ? ` ${attrs}` : "";
      return `<script data-vfs-path="${target}"${attrString}>\n${escapeInlineScript(vfs[target].content)}\n</script>`;
    }
  );

  // Collect sibling .css and .js files not already referenced explicitly.
  const siblingCss: { path: VfsPath; content: string }[] = [];
  const siblingJs: { path: VfsPath; content: string }[] = [];

  const sortedPaths = Object.keys(vfs).sort((a, b) => a.localeCompare(b));
  for (const path of sortedPaths) {
    if (path === htmlPath || injectedPaths.has(path)) continue;
    if (getDirName(path) !== baseDir) continue;

    const lower = path.toLowerCase();
    if (lower.endsWith(".css")) {
      siblingCss.push({ path, content: vfs[path].content });
    } else if (lower.endsWith(".js")) {
      siblingJs.push({ path, content: vfs[path].content });
    }
  }

  const styleBlock = siblingCss
    .map(
      (file) =>
        `<style data-vfs-path="${file.path}">\n${escapeInlineStyle(file.content)}\n</style>`
    )
    .join("\n");

  const scriptBlock = siblingJs
    .map(
      (file) =>
        `<script data-vfs-path="${file.path}">\n${escapeInlineScript(file.content)}\n</script>`
    )
    .join("\n");

  if (styleBlock) {
    if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, `${styleBlock}\n</head>`);
    } else if (/<body\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<body\b[^>]*>/i, (match) => `${styleBlock}\n${match}`);
    } else {
      doc = `${styleBlock}\n${doc}`;
    }
  }

  if (scriptBlock) {
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${scriptBlock}\n</body>`);
    } else {
      doc = `${doc}\n${scriptBlock}`;
    }
  }

  // Inject <base href="about:srcdoc"> and console bridge before user scripts run.
  const headInjection = `<base href="about:srcdoc">\n${buildConsoleBridgeScript()}`;
  if (/<head\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head\b[^>]*>/i, (match) => `${match}\n${headInjection}`);
  } else if (/<html\b[^>]*>/i.test(doc)) {
    doc = doc.replace(
      /<html\b[^>]*>/i,
      (match) => `${match}\n<head>\n${headInjection}\n</head>`
    );
  } else {
    doc = `<!doctype html>\n<html>\n<head>\n${headInjection}\n</head>\n<body>\n${doc}\n</body>\n</html>`;
  }

  return doc;
}
