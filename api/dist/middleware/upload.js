import multer from "multer";
const ALLOWED = new Set(["image/jpeg", "image/jpg", "image/png"]);
const MAX_BYTES = 5 * 1024 * 1024;
export const uploadEventCover = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files: 1 },
    fileFilter(_req, file, cb) {
        if (!ALLOWED.has(file.mimetype)) {
            cb(new Error("Only JPEG and PNG images are allowed"));
            return;
        }
        cb(null, true);
    },
}).single("cover");
