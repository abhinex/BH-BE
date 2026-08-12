import express from "express";
import cors from "cors";
import { config } from "./config.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { supabaseAdmin } from "./lib/supabase.js";
import settingsRoutes from "./routes/settings.js";
import eventsRoutes from "./routes/events.js";
import registrationsRoutes from "./routes/registrations.js";
import paymentsRoutes from "./routes/payments.js";
import adminRoutes from "./routes/admin.js";
import ticketsRoutes from "./routes/tickets.js";
const DB_CHECK_TIMEOUT_MS = 8000;
async function withTimeout(promise, ms, label) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
            }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
export async function verifyDatabaseConnection() {
    try {
        const { error } = await withTimeout(supabaseAdmin.from("site_settings").select("key").limit(1), DB_CHECK_TIMEOUT_MS, "Database check");
        if (error)
            return { ok: false, error: error.message };
        return { ok: true };
    }
    catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}
export function createApp() {
    const app = express();
    const allowedOrigins = new Set(config.corsOrigin
        .split(",")
        .map((o) => o.trim().replace(/\/$/, ""))
        .filter(Boolean));
    const corsOptions = {
        origin(origin, callback) {
            if (!config.isProd && (!origin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
                callback(null, true);
                return;
            }
            // Non-browser clients (health checks, curl) send no Origin
            if (!origin) {
                callback(null, true);
                return;
            }
            const normalized = origin.replace(/\/$/, "");
            if (allowedOrigins.has(normalized)) {
                callback(null, true);
            }
            else {
                callback(new Error("Origin not allowed by CORS"));
            }
        },
        credentials: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
        optionsSuccessStatus: 204,
    };
    app.use(cors(corsOptions));
    app.options("*", cors(corsOptions));
    app.use(express.json({ limit: "1mb" }));
    app.get("/", (_req, res) => {
        res.json({
            service: "backheadclub-api",
            status: "running",
            health: "/api/health",
            docs: "Public site runs on http://localhost:8080 — this port is the REST API only.",
        });
    });
    app.get("/api", (_req, res) => {
        res.json({
            service: "backheadclub-api",
            routes: {
                health: "GET /api/health",
                settings: "GET /api/settings",
                events: "GET /api/events",
                event: "GET /api/events/:slug",
                register: "POST /api/registrations",
                admin: "GET /api/admin/* (auth required)",
            },
        });
    });
    app.get("/api/health", async (_req, res) => {
        const db = await verifyDatabaseConnection();
        if (!db.ok) {
            return res.status(503).json({
                ok: false,
                service: "backheadclub-api",
                database: false,
                error: db.error,
            });
        }
        res.json({ ok: true, service: "backheadclub-api", database: true });
    });
    app.use("/api/settings", settingsRoutes);
    app.use("/api/events", eventsRoutes);
    app.use("/api/registrations", registrationsRoutes);
    app.use("/api/tickets", ticketsRoutes);
    app.use("/api/payments", paymentsRoutes);
    app.use("/api/admin", adminRoutes);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
}
