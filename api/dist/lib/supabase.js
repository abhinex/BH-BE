import { createClient } from "@supabase/supabase-js";
import { config } from "../config.js";
export const supabaseAdmin = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
export async function getUserFromToken(token) {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user)
        return null;
    return data.user;
}
export async function isAdminUser(userId) {
    const { data } = await supabaseAdmin
        .from("user_roles")
        .select("id")
        .eq("user_id", userId)
        .eq("role", "admin")
        .maybeSingle();
    return !!data;
}
export async function isStaffUser(userId) {
    const { data, error } = await supabaseAdmin
        .from("user_roles")
        .select("id")
        .eq("user_id", userId)
        .in("role", ["admin", "manager", "team_member"])
        .limit(1);
    if (error) {
        console.error("isStaffUser query failed:", error.message);
        return false;
    }
    return (data?.length ?? 0) > 0;
}
