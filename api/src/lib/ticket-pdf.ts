import PDFDocument from "pdfkit";
import { generateQrPngBuffer } from "./qr.js";

export type TicketPdfData = {
  registration_code: string;
  full_name: string;
  email: string;
  mobile: string | null;
  city: string | null;
  status: string;
  event_title: string;
  event_date: string | null;
  venue: string | null;
  event_city: string | null;
  verify_url: string;
};

function formatEventDate(iso: string | null): string {
  if (!iso) return "Date TBA";
  return new Date(iso).toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export async function generateTicketPdf(data: TicketPdfData): Promise<Buffer> {
  const qrPng = await generateQrPngBuffer(data.verify_url);
  const dateStr = formatEventDate(data.event_date);
  const venueStr = [data.venue, data.event_city].filter(Boolean).join(", ");

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A5", margin: 36 });
    const chunks: Buffer[] = [];

    doc.on("data", (chunk) => chunks.push(chunk as Buffer));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageW = doc.page.width - 72;

    doc.fontSize(9).fillColor("#cc0000").text("BACK HEAD CLUB", { align: "center" });
    doc.moveDown(0.3);
    doc.fontSize(8).fillColor("#666666").text("ENTRY PASS", { align: "center" });
    doc.moveDown(1);

    doc.moveTo(36, doc.y).lineTo(36 + pageW, doc.y).strokeColor("#000000").lineWidth(1.5).stroke();
    doc.moveDown(0.8);

    doc.fontSize(8).fillColor("#888888").text("EVENT", { continued: false });
    doc.fontSize(18).fillColor("#000000").text(data.event_title, { width: pageW });
    doc.moveDown(0.4);
    doc.fontSize(10).fillColor("#333333").text(dateStr);
    if (venueStr) doc.fontSize(9).fillColor("#555555").text(venueStr);
    doc.moveDown(1);

    doc.moveTo(36, doc.y).lineTo(36 + pageW, doc.y).dash(3, { space: 3 }).strokeColor("#cccccc").lineWidth(0.5).stroke().undash();
    doc.moveDown(0.8);

    const detailsY = doc.y;
    doc.fontSize(8).fillColor("#888888").text("PARTICIPANT");
    doc.fontSize(16).fillColor("#000000").text(data.full_name || "—");
    doc.moveDown(0.6);

    doc.fontSize(8).fillColor("#888888").text("REGISTRATION ID");
    doc.fontSize(20).fillColor("#cc0000").text(data.registration_code);
    doc.moveDown(0.6);

    if (data.email) {
      doc.fontSize(8).fillColor("#888888").text("EMAIL");
      doc.fontSize(10).fillColor("#000000").text(data.email);
      doc.moveDown(0.4);
    }
    if (data.mobile) {
      doc.fontSize(8).fillColor("#888888").text("MOBILE");
      doc.fontSize(10).fillColor("#000000").text(data.mobile);
      doc.moveDown(0.4);
    }
    if (data.city) {
      doc.fontSize(8).fillColor("#888888").text("CITY");
      doc.fontSize(10).fillColor("#000000").text(data.city);
    }

    const qrSize = 110;
    const qrX = 36 + pageW - qrSize;
    doc.image(qrPng, qrX, detailsY, { width: qrSize, height: qrSize });
    doc.fontSize(7).fillColor("#333333").text(
      data.registration_code,
      qrX,
      detailsY + qrSize + 6,
      { width: qrSize, align: "center" },
    );
    doc.fontSize(8).fillColor("#000000").text(
      data.full_name || "Participant",
      qrX,
      detailsY + qrSize + 18,
      { width: qrSize, align: "center" },
    );

    doc.moveDown(2);
    doc.moveTo(36, doc.y).lineTo(36 + pageW, doc.y).strokeColor("#cccccc").lineWidth(0.5).stroke();
    doc.moveDown(0.5);
    doc.fontSize(7).fillColor("#888888").text(
      `Status: ${data.status.toUpperCase()} · Scan QR to verify · Valid for one participant`,
      { align: "center", width: pageW },
    );

    doc.end();
  });
}
