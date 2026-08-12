import { Router } from "express";
import { z } from "zod";
import { ApiError, asyncHandler } from "../lib/errors.js";
import { requireAdmin } from "../middleware/auth.js";
import { uploadEventCover } from "../middleware/upload.js";
import { updateEventSchema } from "../schemas/event.js";
import { supabaseAdmin } from "../lib/supabase.js";
import { generateQrDataUrl, ticketVerifyUrl } from "../lib/qr.js";
import { resolveParticipant } from "../lib/registration.js";
const COVER_BUCKET = "event-covers";
function buildRegistrationExportRow(reg) {
    const fieldValues = reg.field_values && typeof reg.field_values === "object" && !Array.isArray(reg.field_values) ? reg.field_values : {};
    const out = {
        "Registration ID": reg.registration_code || reg.id || "—",
        "Registered At": reg.created_at ? new Date(reg.created_at).toLocaleString() : "—",
        "Full Name": reg.full_name || fieldValues.full_name || "—",
        "Email": reg.email || fieldValues.email || "—",
        "Mobile": reg.mobile || fieldValues.mobile || "—",
        "City": reg.city || fieldValues.city || "—",
        "Status": reg.status || "—",
        "Payment Status": reg.payment_status || "—",
        "Total (₹)": typeof reg.total === "number" ? reg.total / 100 : 0,
        "Paid (₹)": typeof reg.amount_paid === "number" ? reg.amount_paid / 100 : 0,
    };
    for (const [key, value] of Object.entries(fieldValues)) {
        if (key in out)
            continue;
        out[key] = value;
    }
    if (Array.isArray(reg.addon_selections) && reg.addon_selections.length) {
        out["Add-ons"] = reg.addon_selections.map((item) => `${item.name || item.addon_id} ×${item.quantity ?? 1}`).join(", ");
    }
    if (reg.coupon_code)
        out["Coupon"] = reg.coupon_code;
    return out;
}
const router = Router();
router.use(requireAdmin);
router.get("/me", asyncHandler(async (req, res) => {
    res.json({ isAdmin: true, userId: req.userId });
}));
router.get("/dashboard", asyncHandler(async (_req, res) => {
    const [{ count: eventCount }, regs, evs] = await Promise.all([
        supabaseAdmin.from("events").select("*", { count: "exact", head: true }),
        supabaseAdmin
            .from("registrations")
            .select("id, full_name, email, total, amount_paid, payment_status, status, created_at, event_id")
            .order("created_at", { ascending: false })
            .limit(200),
        supabaseAdmin.from("events").select("id, title, is_paid"),
    ]);
    const rows = regs.data || [];
    const events = evs.data || [];
    const evMap = Object.fromEntries(events.map((e) => [e.id, e.title]));
    const evPaidMap = Object.fromEntries(events.map((e) => [e.id, Boolean(e.is_paid)]));
    const cutoff = Date.now() - 86400000;
    const revenue = rows
        .filter((r) => r.payment_status === "paid")
        .reduce((s, r) => s + (r.amount_paid || r.total || 0), 0);
    const grouped = {};
    for (const r of rows) {
        const k = evMap[r.event_id] || "Unassigned";
        grouped[k] = (grouped[k] || 0) + 1;
    }
    res.json({
        stats: {
            events: eventCount || 0,
            registrations: rows.length,
            revenue,
            last24h: rows.filter((r) => new Date(r.created_at).getTime() > cutoff).length,
        },
        recent: rows.slice(0, 10).map((r) => ({
            ...r,
            event_title: evMap[r.event_id] || "—",
        })),
        byEvent: Object.entries(grouped)
            .map(([title, count]) => {
            const matched = events.find((event) => event.title === title);
            return { id: matched?.id, title, count, is_paid: matched ? Boolean(matched.is_paid) : false };
        })
            .filter((item) => item.id)
            .sort((a, b) => b.count - a.count),
    });
}));
// --- Events ---
router.get("/events", asyncHandler(async (_req, res) => {
    const { data, error } = await supabaseAdmin
        .from("events")
        .select("id, slug, title, status, is_paid, base_fee, event_date, city")
        .order("created_at", { ascending: false });
    if (error)
        throw error;
    res.json(data || []);
}));
const createEventSchema = z.object({
    title: z.string().min(1),
    slug: z.string().min(1),
});
router.post("/events", asyncHandler(async (req, res) => {
    const body = createEventSchema.parse(req.body);
    const { data, error } = await supabaseAdmin
        .from("events")
        .insert({ title: body.title.trim(), slug: body.slug, status: "draft" })
        .select("id")
        .single();
    if (error)
        throw new ApiError(400, error.message);
    const defaults = [
        { key: "full_name", label: "Full Name", field_type: "text", required: true, sort_order: 10 },
        { key: "mobile", label: "Mobile Number", field_type: "tel", required: true, sort_order: 20 },
        { key: "email", label: "Email Address", field_type: "email", required: true, sort_order: 30 },
        { key: "date_of_birth", label: "Date of Birth", field_type: "date", required: true, sort_order: 40 },
        { key: "gender", label: "Gender", field_type: "select", required: true, sort_order: 50, options: ["Male", "Female", "Other", "Prefer not to say"] },
        { key: "city", label: "City", field_type: "text", required: true, sort_order: 60 },
        { key: "emergency_contact", label: "Emergency Contact Number", field_type: "tel", required: true, sort_order: 70 },
    ];
    await supabaseAdmin.from("event_fields").insert(defaults.map((d) => ({ ...d, event_id: data.id, options: d.options || [] })));
    res.status(201).json(data);
}));
router.get("/events/:id", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("events")
        .select("*")
        .eq("id", req.params.id)
        .maybeSingle();
    if (error)
        throw error;
    if (!data)
        throw new ApiError(404, "Event not found");
    res.json(data);
}));
router.patch("/events/:id", asyncHandler(async (req, res) => {
    const body = updateEventSchema.parse(req.body);
    const { data, error } = await supabaseAdmin
        .from("events")
        .update(body)
        .eq("id", req.params.id)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json(data);
}));
router.post("/events/:id/cover", (req, res, next) => {
    uploadEventCover(req, res, (err) => {
        if (err) {
            const msg = err instanceof Error ? err.message : "Upload failed";
            next(new ApiError(400, msg));
            return;
        }
        next();
    });
}, asyncHandler(async (req, res) => {
    if (!req.file)
        throw new ApiError(400, "No image file provided");
    const eventId = req.params.id;
    const { data: event, error: eventError } = await supabaseAdmin
        .from("events")
        .select("id")
        .eq("id", eventId)
        .maybeSingle();
    if (eventError)
        throw new ApiError(400, eventError.message);
    if (!event)
        throw new ApiError(404, "Event not found");
    const ext = req.file.mimetype === "image/png" ? "png" : "jpg";
    const path = `${eventId}/cover-${Date.now()}.${ext}`;
    const { error: uploadError } = await supabaseAdmin.storage
        .from(COVER_BUCKET)
        .upload(path, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true,
    });
    if (uploadError)
        throw new ApiError(400, uploadError.message);
    const { data: urlData } = supabaseAdmin.storage.from(COVER_BUCKET).getPublicUrl(path);
    const cover_image_url = urlData.publicUrl;
    const { data, error } = await supabaseAdmin
        .from("events")
        .update({ cover_image_url })
        .eq("id", eventId)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json({ cover_image_url, event: data });
}));
router.delete("/events/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("events").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
// --- Event fields ---
router.get("/events/:eventId/fields", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_fields")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("sort_order");
    if (error)
        throw error;
    res.json(data || []);
}));
router.post("/events/:eventId/fields", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_fields")
        .insert({ ...req.body, event_id: req.params.eventId })
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.status(201).json(data);
}));
router.patch("/event-fields/:id", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_fields")
        .update(req.body)
        .eq("id", req.params.id)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json(data);
}));
router.delete("/event-fields/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("event_fields").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
// --- Event add-ons ---
router.get("/events/:eventId/addons", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_addons")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("sort_order");
    if (error)
        throw error;
    res.json(data || []);
}));
router.post("/events/:eventId/addons", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_addons")
        .insert({ ...req.body, event_id: req.params.eventId })
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.status(201).json(data);
}));
router.patch("/event-addons/:id", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_addons")
        .update(req.body)
        .eq("id", req.params.id)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json(data);
}));
router.delete("/event-addons/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("event_addons").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
// --- Event coupons ---
router.get("/events/:eventId/coupons", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_coupons")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("created_at", { ascending: false });
    if (error)
        throw error;
    res.json(data || []);
}));
router.post("/events/:eventId/coupons", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_coupons")
        .insert({ ...req.body, event_id: req.params.eventId })
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.status(201).json(data);
}));
router.patch("/event-coupons/:id", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_coupons")
        .update(req.body)
        .eq("id", req.params.id)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json(data);
}));
router.delete("/event-coupons/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("event_coupons").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
// --- Event checkboxes ---
router.get("/events/:eventId/checkboxes", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("event_checkboxes")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("sort_order");
    if (error)
        throw new ApiError(400, error.message);
    res.json(data || []);
}));
router.post("/events/:eventId/checkboxes", asyncHandler(async (req, res) => {
    const body = z.object({
        label: z.string().min(1),
        required: z.boolean().optional(),
        sort_order: z.number().int().optional(),
    }).parse(req.body);
    const { data, error } = await supabaseAdmin
        .from("event_checkboxes")
        .insert({ ...body, event_id: req.params.eventId })
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.status(201).json(data);
}));
router.patch("/event-checkboxes/:id", asyncHandler(async (req, res) => {
    const body = z.object({
        label: z.string().min(1).optional(),
        required: z.boolean().optional(),
        sort_order: z.number().int().optional(),
    }).parse(req.body);
    const { data, error } = await supabaseAdmin
        .from("event_checkboxes")
        .update(body)
        .eq("id", req.params.id)
        .select()
        .single();
    if (error)
        throw new ApiError(400, error.message);
    res.json(data);
}));
router.delete("/event-checkboxes/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("event_checkboxes").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
// --- Registrations ---
router.get("/events/:eventId/registrations", asyncHandler(async (req, res) => {
    const { data, error } = await supabaseAdmin
        .from("registrations")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("created_at", { ascending: false });
    if (error)
        throw new ApiError(400, error.message);
    res.json(data || []);
}));
router.post("/events/:eventId/registrations/export", asyncHandler(async (req, res) => {
    const { data: event, error: eventError } = await supabaseAdmin
        .from("events")
        .select("id, title")
        .eq("id", req.params.eventId)
        .maybeSingle();
    if (eventError)
        throw new ApiError(400, eventError.message);
    if (!event)
        throw new ApiError(404, "Event not found");
    const { data, error } = await supabaseAdmin
        .from("registrations")
        .select("*")
        .eq("event_id", req.params.eventId)
        .order("created_at", { ascending: false });
    if (error)
        throw new ApiError(400, error.message);
    const rows = data || [];
    const exportRows = rows.map(buildRegistrationExportRow);
    const { data: saved, error: saveError } = await supabaseAdmin
        .from("registration_exports")
        .insert({
        event_id: event.id,
        event_title: event.title,
        exported_by: req.userId ?? null,
        row_count: exportRows.length,
        payload: {
            event_id: event.id,
            event_title: event.title,
            exported_at: new Date().toISOString(),
            exported_by: req.userId ?? null,
            rows: exportRows,
        },
    })
        .select("id")
        .single();
    if (saveError)
        throw new ApiError(400, saveError.message);
    res.json({
        ok: true,
        export_id: saved?.id,
        row_count: exportRows.length,
        rows: exportRows,
        filename: `${(event.title || "event").replace(/\W+/g, "-").toLowerCase()}-registrations.xlsx`,
    });
}));
router.get("/registrations/:id/ticket", asyncHandler(async (req, res) => {
    const { data: reg, error } = await supabaseAdmin
        .from("registrations")
        .select("id, registration_code, full_name, email, mobile, city, field_values, status, created_at, event_id")
        .eq("id", req.params.id)
        .maybeSingle();
    if (error)
        throw new ApiError(400, error.message);
    if (!reg)
        throw new ApiError(404, "Registration not found");
    if (!reg.registration_code)
        throw new ApiError(404, "Registration has no ticket ID");
    const participant = resolveParticipant(reg);
    const { data: event } = await supabaseAdmin
        .from("events")
        .select("title, event_date, venue, city")
        .eq("id", reg.event_id)
        .maybeSingle();
    const code = reg.registration_code.trim().toUpperCase();
    const verifyUrl = ticketVerifyUrl(code);
    const { data: ticketRow } = await supabaseAdmin
        .from("tickets")
        .select("qr_token")
        .eq("registration_id", reg.id)
        .maybeSingle();
    const qrText = ticketRow?.qr_token || code;
    const qrPayload = qrText.startsWith("http") ? qrText : `ticket:${code}:${qrText}`;
    const qr_data_url = await generateQrDataUrl(qrPayload);
    res.json({
        registration: {
            ...reg,
            registration_code: code,
            full_name: participant.full_name,
            email: participant.email,
            mobile: participant.mobile,
            city: participant.city,
        },
        event,
        qr_data_url,
        verify_url: verifyUrl,
    });
}));
// --- Site settings ---
router.get("/settings", asyncHandler(async (_req, res) => {
    const { data, error } = await supabaseAdmin.from("site_settings").select("key, value");
    if (error)
        throw error;
    res.json(data || []);
}));
router.put("/settings", asyncHandler(async (req, res) => {
    const items = z.array(z.object({ key: z.string(), value: z.string() })).parse(req.body);
    const { error } = await supabaseAdmin.from("site_settings").upsert(items, { onConflict: "key" });
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
router.delete("/settings/:key", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("site_settings").delete().eq("key", req.params.key);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
const staffRoles = ["admin", "manager", "team_member"];
async function findAuthUserByEmail(email) {
    const normalized = email.trim().toLowerCase();
    let page = 1;
    const perPage = 1000;
    while (true) {
        const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
        if (error)
            throw error;
        const users = data?.users ?? [];
        const match = users.find((u) => u.email?.toLowerCase() === normalized);
        if (match)
            return match;
        if (users.length < perPage)
            return null;
        page += 1;
        if (page > 10)
            return null;
    }
}
function generateRandomPassword() {
    return Array.from({ length: 12 }, () => Math.random().toString(36).slice(-1) || "a")
        .join("")
        .padEnd(12, "A");
}
// --- Admin users ---
router.get("/users", asyncHandler(async (_req, res) => {
    const { data: roles, error } = await supabaseAdmin
        .from("user_roles")
        .select("id, user_id, role")
        .in("role", staffRoles);
    if (error)
        throw error;
    if (!roles?.length) {
        res.json([]);
        return;
    }
    const ids = roles.map((r) => r.user_id);
    const { data: profs } = await supabaseAdmin.from("profiles").select("id, email, full_name").in("id", ids);
    const map = Object.fromEntries((profs || []).map((p) => [p.id, p]));
    res.json(roles.map((r) => ({
        ...r,
        email: map[r.user_id]?.email,
        full_name: map[r.user_id]?.full_name,
    })));
}));
router.post("/users/grant", asyncHandler(async (req, res) => {
    const { email, role, password } = z
        .object({
        email: z.string().email(),
        role: z.enum(staffRoles),
        password: z.string().min(8).optional(),
    })
        .parse(req.body);
    const emailLower = email.trim().toLowerCase();
    let authUser = await findAuthUserByEmail(emailLower);
    const finalPassword = password || generateRandomPassword();
    if (!authUser) {
        const { data, error: createErr } = await supabaseAdmin.auth.admin.createUser({
            email: emailLower,
            password: finalPassword,
            email_confirm: true,
        });
        if (createErr || !data?.user) {
            throw new ApiError(400, createErr?.message || "Unable to create auth user");
        }
        authUser = data.user;
    }
    else {
        const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
            password: finalPassword,
            email_confirm: true,
        });
        if (updateErr)
            throw new ApiError(400, updateErr.message);
    }
    await supabaseAdmin.from("profiles").upsert({ id: authUser.id, email: authUser.email, full_name: authUser.email }, { onConflict: "id" });
    const { error } = await supabaseAdmin.from("user_roles").upsert({ user_id: authUser.id, role }, { onConflict: "user_id,role" });
    if (error)
        throw new ApiError(400, error.message);
    res.status(201).json({ ok: true, password: finalPassword });
}));
router.delete("/users/:id", asyncHandler(async (req, res) => {
    const { error } = await supabaseAdmin.from("user_roles").delete().eq("id", req.params.id);
    if (error)
        throw new ApiError(400, error.message);
    res.json({ ok: true });
}));
export default router;
