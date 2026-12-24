// Only the parts of the Cloudflare runtime that this project uses.
declare module "*.png" {
  const data: ArrayBuffer;
  export default data;
}
declare module "*.svg" {
  const data: ArrayBuffer;
  export default data;
}
declare module "*.md" {
  const text: string;
  export default text;
}
declare module "cloudflare:node" {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
declare module "cloudflare:workers" {
  export abstract class DurableObject<Env> {
    constructor(ctx: { storage: { sql: import("./sqlStores.js").SqlDatabase } }, env: Env);
    protected env: Env;
  }
}
