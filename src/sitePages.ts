import type { Express } from "express";
import { escapeHtml } from "./auth.js";

/** Markdown for the public pages that Google asks a hosted service to have. */
export interface SitePages {
  home: string;
  privacy: string;
  terms: string;
  /** Search Console's token, which proves who owns this address. */
  siteVerification?: string;
}

const LINKS: Record<string, string> = { "PRIVACY.md": "/privacy", "TERMS.md": "/terms" };

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/&#60;(https:\/\/[^\s&]+)&#62;/g, '<a href="$1">$1</a>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, target: string) => {
      const href = LINKS[target] ?? target;
      return /^(https:\/\/|\/)/.test(href) ? `<a href="${href}">${label}</a>` : whole;
    });
}

/** Covers only the Markdown used in docs/: headings, lists, links, bold and code. */
export function renderMarkdown(markdown: string): string {
  return markdown
    .replace(/\r/g, "")
    .trim()
    .split(/\n{2,}/)
    .map((block) => {
      const heading = /^(#{1,3}) (.+)$/.exec(block);
      if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
      const lines = block.split("\n");
      for (const [tag, marker] of [["ul", /^- /], ["ol", /^\d+\. /]] as const) {
        if (lines.every((line) => marker.test(line))) {
          return `<${tag}>${lines.map((line) => `<li>${inline(line.replace(marker, ""))}</li>`).join("")}</${tag}>`;
        }
      }
      return `<p>${inline(lines.join(" "))}</p>`;
    })
    .join("\n");
}

export function registerSitePages(app: Express, pages: SitePages): void {
  const verification = pages.siteVerification
    ? `\n<meta name="google-site-verification" content="${escapeHtml(pages.siteVerification)}">`
    : "";
  for (const [path, title, markdown] of [
    ["/", "Forms MCP", pages.home],
    ["/privacy", "Privacy Policy - Forms MCP", pages.privacy],
    ["/terms", "Terms of Service - Forms MCP", pages.terms],
  ]) {
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${verification}
<title>${title}</title>
<link rel="icon" type="image/svg+xml" href="/logo.svg">
<style>
body{font:16px/1.6 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem;color:#1f1f1f;background:#fff}
code{overflow-wrap:anywhere}a{color:#0b3b45}li{margin:.4rem 0}
</style></head><body>
<a href="/"><img src="/logo.svg" alt="Forms MCP home" width="64" height="64" style="border-radius:22%"></a>
${renderMarkdown(markdown)}
</body></html>`;
    app.get(path, (_req, res) => {
      res
        .set({
          "Cache-Control": "public, max-age=300",
          "Content-Security-Policy":
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
        })
        .type("html")
        .send(html);
    });
  }
}
