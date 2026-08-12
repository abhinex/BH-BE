import { createApp, verifyDatabaseConnection } from "./app.js";
import { config } from "./config.js";
const app = createApp();
async function start() {
    const db = await verifyDatabaseConnection();
    if (!db.ok) {
        console.error(`\n❌ Database check failed on startup: ${db.error}\n`);
        process.exit(1);
    }
    const server = app.listen(config.port, "0.0.0.0", () => {
        console.log(`API running on http://localhost:${config.port}`);
        console.log(`Health: http://localhost:${config.port}/api/health`);
        console.log(`skipPayment=${config.skipPayment} cors=${config.corsOrigin}`);
    });
    server.on("error", (err) => {
        if (err.code === "EADDRINUSE") {
            const isWin = process.platform === "win32";
            const stopHint = isWin
                ? `netstat -ano | findstr :${config.port}\n   taskkill /PID <pid> /F`
                : `lsof -ti :${config.port} | xargs kill`;
            console.error(`\n❌ Port ${config.port} is already in use.\n` +
                `   Stop the old server:\n   ${stopHint}\n`);
            process.exit(1);
        }
        throw err;
    });
}
start().catch((err) => {
    console.error(err);
    process.exit(1);
});
