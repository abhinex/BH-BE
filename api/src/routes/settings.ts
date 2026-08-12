import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { supabaseAdmin } from "../lib/supabase.js";

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const { data, error } = await supabaseAdmin.from("site_settings").select("key, value");
    if (error) throw error;
    res.json(data || []);
  }),
);

export default router;
