import { z } from "zod";
/** Accept Postgres / ISO strings; store canonical UTC ISO (Z). */
export const timestamptzSchema = z
    .union([z.string(), z.null()])
    .optional()
    .transform((value, ctx) => {
    if (value == null || value === "")
        return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid datetime" });
        return z.NEVER;
    }
    return parsed.toISOString();
});
export const updateEventSchema = z.object({
    title: z.string().min(1).optional(),
    slug: z.string().min(1).optional(),
    tagline: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    cover_image_url: z.string().nullable().optional(),
    event_date: timestamptzSchema,
    venue: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    status: z.enum(["draft", "published", "closed"]).optional(),
    is_paid: z.boolean().optional(),
    base_fee: z.number().int().min(0).optional(),
    capacity: z.number().int().positive().nullable().optional(),
    registration_opens_at: timestamptzSchema,
    registration_closes_at: timestamptzSchema,
    rules_conditions: z.string().nullable().optional(),
    is_active: z.boolean().optional(),
    is_live: z.boolean().optional(),
});
