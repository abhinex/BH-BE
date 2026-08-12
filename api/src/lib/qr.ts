import QRCode from "qrcode";
import { config } from "../config.js";

const QR_OPTIONS = {
  width: 512,
  margin: 2,
  errorCorrectionLevel: "H" as const,
  color: { dark: "#000000", light: "#ffffff" },
};

export function getSiteUrl(): string {
  const explicit = process.env.SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  return config.corsOrigin.split(",")[0].trim().replace(/\/$/, "");
}

export function ticketVerifyUrl(registrationCode: string): string {
  const code = registrationCode.trim().toUpperCase();
  return `${getSiteUrl()}/ticket/${encodeURIComponent(code)}?scan=1`;
}

/** PNG as base64 data URL — uses https://www.npmjs.com/package/qrcode */
export async function generateQrDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, QR_OPTIONS);
}

export async function generateQrPngBuffer(text: string): Promise<Buffer> {
  return QRCode.toBuffer(text, { ...QR_OPTIONS, type: "png" });
}
