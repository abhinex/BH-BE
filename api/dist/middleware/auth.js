import { ApiError } from "../lib/errors.js";
import { getUserFromToken, isStaffUser } from "../lib/supabase.js";
export async function requireAdmin(req, _res, next) {
    try {
        const header = req.headers.authorization;
        if (!header?.startsWith("Bearer ")) {
            throw new ApiError(401, "Missing auth token");
        }
        const token = header.slice(7);
        const user = await getUserFromToken(token);
        if (!user)
            throw new ApiError(401, "Invalid or expired token");
        const staff = await isStaffUser(user.id);
        if (!staff)
            throw new ApiError(403, "Staff access required");
        req.userId = user.id;
        next();
    }
    catch (err) {
        next(err);
    }
}
