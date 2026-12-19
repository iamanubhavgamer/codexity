import { normalizePath, type VfsMap, type VfsPath } from "@/types/vfs";

function getDirName(path: VfsPath): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function resolveRelativePath(baseDir: string, href: string): VfsPath | null {
  const cleaned = href.split(/[?#]/)[0]?.trim() ?? "";
  if (
    !cleaned ||
    /^(?:https?:|data:|blob:|\/\/)/i.test(cleaned)
  ) {
    return null;
  }

  const candidate = baseDir && !cleaned.startsWith("/")
    ? `${baseDir}/${cleaned}`
    : cleaned;
  return normalizePath(candidate);
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

/**
 * Builds a self-contained HTML srcDoc string by inlining matching or sibling
 * `.css` and `.js` files from the VFS. Intended strictly for rendering inside
 * `<iframe sandbox="allow-scripts" srcDoc={...} />` (no `allow-same-origin`).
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

  return doc;
}
