import { createDashboardServer } from './server/telemetry-server.js';

const { start } = createDashboardServer();
const { host, port } = await start();
console.log(`ReadPilot Dashboard & Telemetry Server running at http://${host}:${port}`);
