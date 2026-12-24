// Cloudflare has no assets folder at run time, so its build puts the files in the bundle.
import pngData from "../assets/logo.png";
import svgData from "../assets/logo.svg";

export const png = Buffer.from(pngData);
export const svg = Buffer.from(svgData);
