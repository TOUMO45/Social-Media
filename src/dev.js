// Starts the mock platform server and the app together, so the whole flow works with no real accounts.
import { startMock } from '../mock/server.js';
const mockPort = Number(process.env.MOCK_PORT || 4010);
await startMock(mockPort);
process.env.MOCK_URL = `http://127.0.0.1:${mockPort}`;
process.env.SCHEDULER_INTERVAL_MS ||= '5000';
await import('./server.js');
