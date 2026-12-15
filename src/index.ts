import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const { app, db } = createApp(config);

const server = app.listen(config.port, () => {
  console.log(`gym-mcp listening on http://127.0.0.1:${config.port} (readOnly=${config.readOnly})`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
