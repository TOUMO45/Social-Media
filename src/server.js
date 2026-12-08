import { createApp } from './app.js';
import { config } from './config.js';

const { server, scheduler } = createApp();
server.listen(config.port, config.host, () => {
  console.log(`Metricook running on ${config.publicUrl} (port ${config.port})`);
  if (config.mockUrl) console.log(`Sandbox mode: mock platforms at ${config.mockUrl}`);
  scheduler.start();
});
const shutdown = () => { scheduler.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
