import { createHandlers } from '../lib/handlers.mjs';

export default { fetch: createHandlers().publish };
