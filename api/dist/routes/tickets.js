import { Router } from "express";
import { ApiError, asyncHandler } from "../lib/errors.js";
import { generateQrDataUrl, generateQrPngBuffer, ticketVerifyUrl } from "../lib/qr.js";
import { resolveParticipant } from "../lib/registration.js";
import { generateTicketPdf } from "../lib/ticket-pdf.js";
import { getUserFromToken } from "../lib/supabase.js";
import { supabaseAdmin } from "../lib/supabase.js";
const router = Router();
function normalizeCode(raw) {
    const code = raw.trim().toUpperCase();
    const match = code.match(/^BHC-(\d+)$/);
    if (match)
        return `BHC-${match[1].padStart(4, "0")}`;
    return code;
}
function looksLikeUuid(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
async function getTicketQrText(registrationId, fallbackCode) {
    if (registrationId) {
        const { data: ticketRow } = await supabaseAdmin
            .from("tickets")
            .select("qr_token")
            .eq("registration_id", registrationId)
            .maybeSingle();
        if (ticketRow?.qr_token)
            return ticketRow.qr_token;
    }
    return normalizeCode(fallbackCode);
}
async function getTicketByCode(rawCode) {
    const code = normalizeCode(rawCode);
    const { data: reg, error } = await supabaseAdmin
        .from("registrations")
        .select("id, registration_code, full_name, email, mobile, city, field_values, status, created_at, event_id")
        .eq("registration_code", code)
        .maybeSingle();
    if (error)
        throw new ApiError(400, error.message);
    if (!reg)
        throw new ApiError(404, "Ticket not found");
    if (!reg.registration_code)
        throw new ApiError(404, "Ticket has no registration ID");
    const participant = resolveParticipant(reg);
    const { data: event } = await supabaseAdmin
        .from("events")
        .select("title, event_date, venue, city")
        .eq("id", reg.event_id)
        .maybeSingle();
    const registrationCode = normalizeCode(reg.registration_code);
    const verifyUrl = ticketVerifyUrl(registrationCode);
    const qrText = await getTicketQrText(reg.id, registrationCode);
    const qrPayload = qrText.startsWith("http") ? qrText : `ticket:${registrationCode}:${qrText}`;
    const qr_data_url = await generateQrDataUrl(qrPayload);
    return {
        registration: {
            id: reg.id,
            registration_code: registrationCode,
            full_name: participant.full_name,
            email: participant.email,
            mobile: participant.mobile,
            city: participant.city,
            status: reg.status,
            created_at: reg.created_at,
        },
        event: event || { title: "Event", event_date: null, venue: null, city: null },
        qr_data_url,
        verify_url: verifyUrl,
        pdf_url: `/api/tickets/${encodeURIComponent(registrationCode)}/ticket.pdf`,
    };
}
async function getStaffUser(req) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer "))
        throw new ApiError(401, "Missing auth token");
    const user = await getUserFromToken(header.slice(7));
    if (!user)
        throw new ApiError(401, "Invalid or expired token");
    return user;
}
router.get("/scan/:qrToken", asyncHandler(async (req, res) => {
    const { qrToken } = req.params;
    const tokenValue = Array.isArray(qrToken) ? qrToken[0] ?? "" : qrToken;
    let ticket = null;
    let ticketError = null;
    const { data: tokenTicket, error: tokenTicketError } = await supabaseAdmin
        .from("tickets")
        .select("id, ticket_number, status, event_id, registration_id")
        .eq("qr_token", tokenValue)
        .maybeSingle();
    if (tokenTicketError)
        ticketError = tokenTicketError;
    else
        ticket = tokenTicket;
    if (!ticket && !ticketError) {
        const normalizedCode = normalizeCode(tokenValue);
        const { data: regRow } = await supabaseAdmin
            .from("registrations")
            .select("id")
            .eq("registration_code", normalizedCode)
            .maybeSingle();
        if (regRow?.id) {
            const { data: regTicket, error: regTicketError } = await supabaseAdmin
                .from("tickets")
                .select("id, ticket_number, status, event_id, registration_id")
                .eq("registration_id", regRow.id)
                .maybeSingle();
            if (regTicketError)
                ticketError = regTicketError;
            else
                ticket = regTicket;
        }
    }
    if (ticketError)
        throw new ApiError(400, ticketError.message);
    if (!ticket)
        throw new ApiError(404, "Invalid QR code.");
    if (ticket.status !== "active")
        throw new ApiError(400, "This ticket has been cancelled.");
    const { data: registration, error: regError } = await supabaseAdmin
        .from("registrations")
        .select("id, full_name, email, mobile, city, field_values, event_id")
        .eq("id", ticket.registration_id)
        .maybeSingle();
    if (regError)
        throw new ApiError(400, regError.message);
    if (!registration)
        throw new ApiError(404, "Ticket not found.");
    const { data: event, error: eventError } = await supabaseAdmin
        .from("events")
        .select("id, title, event_start_at, event_end_at, timezone")
        .eq("id", ticket.event_id)
        .maybeSingle();
    if (eventError)
        throw new ApiError(400, eventError.message);
    if (!event)
        throw new ApiError(404, "Event not found.");
    const now = new Date();
    const start = event.event_start_at ? new Date(event.event_start_at) : null;
    const end = event.event_end_at ? new Date(event.event_end_at) : null;
    if (start && now < start) {
        throw new ApiError(400, "This ticket is not yet valid. The event has not started.");
    }
    if (end && now > end) {
        throw new ApiError(400, "This ticket has expired. The event collection period has ended.");
    }
    const { data: items } = await supabaseAdmin
        .from("collection_items")
        .select("id, item_type, item_name, status")
        .eq("ticket_id", ticket.id)
        .order("item_name");
    const participant = resolveParticipant(registration);
    res.json({
        ok: true,
        valid: true,
        ticket: {
            id: ticket.id,
            ticket_number: ticket.ticket_number,
            status: ticket.status,
            user_name: participant.full_name || registration.full_name || "Participant",
            email: participant.email || registration.email,
            mobile: participant.mobile || registration.mobile,
            city: participant.city || registration.city,
        },
        event: {
            id: event.id,
            title: event.title,
        },
        items: (items || []).map((item) => ({
            id: item.id,
            item_type: item.item_type,
            name: item.item_name,
            status: item.status,
        })),
    });
}));
router.post("/:ticketId/items/:itemId/collect", asyncHandler(async (req, res) => {
    const staff = await getStaffUser(req);
    const { ticketId, itemId } = req.params;
    const { data: ticket, error: ticketError } = await supabaseAdmin
        .from("tickets")
        .select("id, status, event_id")
        .eq("id", ticketId)
        .maybeSingle();
    if (ticketError)
        throw new ApiError(400, ticketError.message);
    if (!ticket)
        throw new ApiError(404, "Ticket not found.");
    if (ticket.status !== "active")
        throw new ApiError(400, "This ticket has been cancelled.");
    const { data: event, error: eventError } = await supabaseAdmin
        .from("events")
        .select("event_start_at, event_end_at")
        .eq("id", ticket.event_id)
        .maybeSingle();
    if (eventError)
        throw new ApiError(400, eventError.message);
    if (!event)
        throw new ApiError(404, "Event not found.");
    const now = new Date();
    const start = event.event_start_at ? new Date(event.event_start_at) : null;
    const end = event.event_end_at ? new Date(event.event_end_at) : null;
    if (start && now < start)
        throw new ApiError(400, "This ticket is not yet valid. The event has not started.");
    if (end && now > end)
        throw new ApiError(400, "This ticket has expired. The event collection period has ended.");
    const { data: item, error: itemError } = await supabaseAdmin
        .from("collection_items")
        .select("id, ticket_id, status")
        .eq("id", itemId)
        .eq("ticket_id", ticket.id)
        .maybeSingle();
    if (itemError)
        throw new ApiError(400, itemError.message);
    if (!item)
        throw new ApiError(404, "Collection item not found.");
    if (item.status !== "pending")
        throw new ApiError(400, "This item has already been collected.");
    const { data, error } = await supabaseAdmin
        .from("collection_items")
        .update({
        status: "done",
        collected_at: new Date().toISOString(),
        collected_by: staff.id,
    })
        .eq("id", item.id)
        .eq("status", "pending")
        .select("id, item_type, item_name")
        .single();
    if (error)
        throw new ApiError(400, error.message);
    if (!data)
        throw new ApiError(400, "This item has already been collected or is not available.");
    await supabaseAdmin.from("collection_logs").insert({
        ticket_id: ticket.id,
        collection_item_id: data.id,
        item_type: data.item_type,
        action: "collected",
        collected_by: staff.id,
        collected_at: new Date().toISOString(),
    });
    res.json({ ok: true, message: "Item successfully marked as collected.", item: data });
}));
router.get("/:tid", asyncHandler(async (req, res) => {
    const tid = String(req.params.tid ?? "");
    if (!looksLikeUuid(tid)) {
        const ticket = await getTicketByCode(tid);
        res.json({
            ok: true,
            ticket: {
                id: ticket.registration.id,
                ticket_number: ticket.registration.registration_code,
                status: ticket.registration.status,
                user_name: ticket.registration.full_name,
            },
            event: ticket.event,
            items: [],
        });
    }
    const { data: ticket, error: ticketError } = await supabaseAdmin
        .from("tickets")
        .select("id, ticket_number, status, event_id, registration_id")
        .eq("id", tid)
        .maybeSingle();
    if (ticketError)
        throw new ApiError(400, ticketError.message);
    if (!ticket)
        throw new ApiError(404, "Ticket not found.");
    const { data: registration } = await supabaseAdmin
        .from("registrations")
        .select("full_name, email, mobile, city, field_values")
        .eq("id", ticket.registration_id)
        .maybeSingle();
    const { data: event } = await supabaseAdmin
        .from("events")
        .select("title, event_start_at, event_end_at")
        .eq("id", ticket.event_id)
        .maybeSingle();
    const { data: items } = await supabaseAdmin
        .from("collection_items")
        .select("id, item_type, item_name, status")
        .eq("ticket_id", ticket.id)
        .order("item_name");
    res.json({
        ok: true,
        ticket: {
            id: ticket.id,
            ticket_number: ticket.ticket_number,
            status: ticket.status,
            user_name: registration?.full_name || "Participant",
        },
        event: event || { title: "Event" },
        items: (items || []).map((item) => ({ id: item.id, name: item.item_name, status: item.status })),
    });
}));
router.get("/:code/ticket.pdf", asyncHandler(async (req, res) => {
    const ticket = await getTicketByCode(String(req.params.code));
    const { registration, event, verify_url } = ticket;
    const pdf = await generateTicketPdf({
        registration_code: registration.registration_code,
        full_name: registration.full_name || "Participant",
        email: registration.email || "",
        mobile: registration.mobile,
        city: registration.city,
        status: registration.status,
        event_title: event.title,
        event_date: event.event_date,
        venue: event.venue,
        event_city: event.city,
        verify_url,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="ticket-${registration.registration_code}.pdf"`);
    res.send(pdf);
}));
router.get("/:code/qr.png", asyncHandler(async (req, res) => {
    const code = normalizeCode(String(req.params.code));
    const { data: registration } = await supabaseAdmin
        .from("registrations")
        .select("id")
        .eq("registration_code", code)
        .maybeSingle();
    const qrText = await getTicketQrText(registration?.id ?? null, code);
    const qrPayload = qrText.startsWith("http") ? qrText : `ticket:${code}:${qrText}`;
    const png = await generateQrPngBuffer(qrPayload);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Disposition", `inline; filename="ticket-${code}.png"`);
    res.send(png);
}));
router.get("/:code", asyncHandler(async (req, res) => {
    const ticket = await getTicketByCode(String(req.params.code));
    res.json(ticket);
}));
export default router;
