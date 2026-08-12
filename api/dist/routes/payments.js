import { createHmac } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { ApiError, asyncHandler } from "../lib/errors.js";
import { config } from "../config.js";
import { supabaseAdmin } from "../lib/supabase.js";
const router = Router();
const createOrderSchema = z.object({
    registration_id: z.string().uuid(),
});
router.post("/razorpay/create-order", asyncHandler(async (req, res) => {
    const { registration_id } = createOrderSchema.parse(req.body);
    if (!config.razorpayKeyId || !config.razorpayKeySecret) {
        throw new ApiError(500, "Razorpay not configured");
    }
    const { data: reg, error: regErr } = await supabaseAdmin
        .from("registrations")
        .select("id, total, payment_status, status, events(currency)")
        .eq("id", registration_id)
        .maybeSingle();
    if (regErr || !reg)
        throw new ApiError(404, "Registration not found");
    if (reg.payment_status === "paid")
        throw new ApiError(400, "Already paid");
    if (!reg.total || reg.total <= 0)
        throw new ApiError(400, "No amount due");
    const currency = reg.events?.currency || "INR";
    const auth = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString("base64");
    const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            amount: reg.total,
            currency,
            receipt: `reg_${registration_id.slice(0, 20)}`,
            notes: { registration_id },
        }),
    });
    const order = await orderRes.json();
    if (!orderRes.ok) {
        throw new ApiError(502, order.error?.description || "Razorpay error");
    }
    await supabaseAdmin
        .from("registrations")
        .update({ payment_provider: "razorpay", payment_order_id: order.id })
        .eq("id", registration_id);
    await supabaseAdmin.from("payments").insert({
        registration_id,
        provider: "razorpay",
        order_id: order.id,
        amount: reg.total,
        currency,
        status: "created",
        raw: order,
    });
    res.json({ order_id: order.id, amount: reg.total, currency });
}));
const verifySchema = z.object({
    registration_id: z.string().uuid(),
    razorpay_order_id: z.string().min(1),
    razorpay_payment_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
});
router.post("/razorpay/verify", asyncHandler(async (req, res) => {
    const body = verifySchema.parse(req.body);
    if (!config.razorpayKeySecret) {
        throw new ApiError(500, "Razorpay not configured");
    }
    const expected = createHmac("sha256", config.razorpayKeySecret)
        .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
        .digest("hex");
    if (expected !== body.razorpay_signature) {
        throw new ApiError(400, "Invalid signature");
    }
    const { data: reg } = await supabaseAdmin
        .from("registrations")
        .select("id, total, payment_order_id")
        .eq("id", body.registration_id)
        .maybeSingle();
    if (!reg)
        throw new ApiError(404, "Registration not found");
    if (reg.payment_order_id && reg.payment_order_id !== body.razorpay_order_id) {
        throw new ApiError(400, "Order mismatch");
    }
    await supabaseAdmin.from("registrations").update({
        payment_status: "paid",
        status: "confirmed",
        payment_id: body.razorpay_payment_id,
        amount_paid: reg.total,
    }).eq("id", body.registration_id);
    await supabaseAdmin.from("payments").update({
        payment_id: body.razorpay_payment_id,
        signature: body.razorpay_signature,
        status: "paid",
    }).eq("order_id", body.razorpay_order_id);
    res.json({ ok: true });
}));
export default router;
