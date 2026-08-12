import { Router } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ApiError, asyncHandler } from "../lib/errors.js";
import { config } from "../config.js";
import { supabaseAdmin } from "../lib/supabase.js";

const router = Router();

const bodySchema = z.object({
  event_slug: z.string().min(1),
  field_values: z.record(z.any()),
  addon_selections: z.array(z.object({
    addon_id: z.string().uuid(),
    quantity: z.number().int().min(0),
  })).optional().default([]),
  coupon_code: z.string().nullable().optional(),
  checkbox_values: z.record(z.boolean()).optional().default({}),
});

function makeQrToken() {
  return randomBytes(24).toString("hex");
}

function makeTicketNumber(eventTitle: string, sequence: number) {
  const slug = (eventTitle || "event").replace(/\W+/g, "-").toLowerCase();
  return `${slug.toUpperCase().slice(0, 6)}-${String(sequence).padStart(4, "0")}`;
}

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const body = bodySchema.parse(req.body);

    const { data: ev, error: evErr } = await supabaseAdmin
      .from("events")
      .select("id, slug, title, registration_opens_at, registration_closes_at")
      .eq("slug", body.event_slug)
      .maybeSingle();

    if (evErr) throw new ApiError(400, evErr.message);
    if (!ev) throw new ApiError(404, "Event not found");

    const now = new Date();
    if (ev.registration_opens_at && now < new Date(ev.registration_opens_at)) {
      throw new ApiError(400, "Registration has not opened yet");
    }
    if (ev.registration_closes_at && now > new Date(ev.registration_closes_at)) {
      throw new ApiError(400, "Registration has closed");
    }

    const { data, error } = await supabaseAdmin.rpc("register_for_event", {
      _event_slug: body.event_slug,
      _field_values: body.field_values,
      _addon_selections: body.addon_selections,
      _coupon_code: body.coupon_code ?? null,
      _checkbox_values: body.checkbox_values,
    });

    if (error) throw new ApiError(400, error.message);

    const result = data as {
      registration_id: string;
      requires_payment: boolean;
      status: string;
      total: number;
      [key: string]: unknown;
    };

    if (config.skipPayment && result.requires_payment) {
      await supabaseAdmin
        .from("registrations")
        .update({
          status: "confirmed",
          payment_status: "pending",
        })
        .eq("id", result.registration_id);

      result.requires_payment = false;
      result.status = "confirmed";
    }

    const { data: existingTicket } = await supabaseAdmin
      .from("tickets")
      .select("id")
      .eq("registration_id", result.registration_id)
      .maybeSingle();

    if (!existingTicket) {
      const { count } = await supabaseAdmin
        .from("tickets")
        .select("id", { count: "exact", head: true });

      const ticketNumber = makeTicketNumber(ev?.title || "event", (count || 0) + 1);
      const qrToken = makeQrToken();

      const { data: ticketData, error: ticketError } = await supabaseAdmin
        .from("tickets")
        .insert({
          event_id: ev!.id,
          registration_id: result.registration_id,
          ticket_number: ticketNumber,
          qr_token: qrToken,
          status: "active",
        })
        .select("id")
        .single();

      if (ticketError) throw new ApiError(400, ticketError.message);

      const defaultItems = [
        { item_type: "tshirt", item_name: "T-Shirt" },
        { item_type: "water", item_name: "Water" },
        { item_type: "food", item_name: "Food" },
      ];

      await supabaseAdmin.from("collection_items").insert(
        defaultItems.map((item) => ({
          ticket_id: ticketData.id,
          item_type: item.item_type,
          item_name: item.item_name,
          status: "pending",
        })),
      );
    }

    res.status(201).json(result);
  }),
);

export default router;
