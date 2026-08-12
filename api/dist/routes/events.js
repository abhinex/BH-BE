import { Router } from "express";
import { z } from "zod";
import { ApiError, asyncHandler } from "../lib/errors.js";
import { supabaseAdmin } from "../lib/supabase.js";
const router = Router();
const listQuery = z.object({
    status: z.enum(["published", "draft", "closed"]).optional(),
    limit: z.coerce.number().int().positive().optional(),
    upcoming: z.coerce.boolean().optional(),
});
router.get("/", asyncHandler(async (req, res) => {
    const query = listQuery.parse(req.query);
    let q = supabaseAdmin
        .from("events")
        .select("id, slug, title, tagline, cover_image_url, event_date, venue, city, is_paid, base_fee, status, sort_order, is_live, is_active, registration_opens_at, registration_closes_at")
        .order("event_date", { ascending: true, nullsFirst: false })
        .order("sort_order", { ascending: true });
    if (query.status)
        q = q.eq("status", query.status);
    if (query.status === "published") {
        q = q.eq("is_active", true).eq("is_live", true);
        if (query.upcoming !== false) {
            q = q.or(`event_date.is.null,event_date.gte.${new Date().toISOString()}`);
        }
    }
    if (query.limit)
        q = q.limit(query.limit);
    const { data, error } = await q;
    if (error)
        throw new ApiError(400, error.message);
    res.set("Cache-Control", "no-store");
    res.json(data || []);
}));
router.get("/:slug", asyncHandler(async (req, res) => {
    const { data: event, error } = await supabaseAdmin
        .from("events")
        .select("*")
        .eq("slug", req.params.slug)
        .eq("status", "published")
        .eq("is_active", true)
        .eq("is_live", true)
        .maybeSingle();
    if (error)
        throw new ApiError(400, error.message);
    if (!event)
        throw new ApiError(404, "Event not found");
    if (event.event_date && new Date(event.event_date) < new Date()) {
        throw new ApiError(404, "Event not found");
    }
    const [{ data: fields }, { data: addons }, { data: checkboxes }] = await Promise.all([
        supabaseAdmin.from("event_fields").select("*").eq("event_id", event.id).eq("is_visible", true).order("sort_order"),
        supabaseAdmin.from("event_addons").select("*").eq("event_id", event.id).eq("is_enabled", true).order("sort_order"),
        supabaseAdmin.from("event_checkboxes").select("*").eq("event_id", event.id).order("sort_order"),
    ]);
    res.set("Cache-Control", "no-store");
    res.json({ event, fields: fields || [], addons: addons || [], checkboxes: checkboxes || [] });
}));
export default router;
