import type { Express } from "express";
import { png, svg } from "#logo-files";

const icon = (src: string, mimeType: string, size: string) => ({ src, mimeType, sizes: [size] });

/** Icons shown by MCP clients: links for a hosted server, inline data for a local one. */
export function logoIcons(publicBaseUrl?: string) {
  return publicBaseUrl
    ? [
        icon(`${publicBaseUrl}/logo.png`, "image/png", "512x512"),
        icon(`${publicBaseUrl}/logo.svg`, "image/svg+xml", "any"),
      ]
    : [icon(`data:image/svg+xml;base64,${svg.toString("base64")}`, "image/svg+xml", "any")];
}

export function registerLogoRoutes(app: Express): void {
  for (const [paths, type, body] of [
    [["/logo.png", "/favicon.ico"], "image/png", png],
    [["/logo.svg"], "image/svg+xml", svg],
  ] as const) {
    app.get([...paths], (_req, res) => {
      res
        .set({
          "Cache-Control": "public, max-age=86400",
          "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff",
        })
        .type(type)
        .send(body);
    });
  }
}
