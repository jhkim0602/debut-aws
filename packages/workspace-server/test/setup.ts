/**
 * Vitest setup: polyfill globalThis.WebSocket for Node.js
 * Required by @hocuspocus/provider which expects a browser-like WebSocket global.
 */
import WebSocket from 'ws';

// @ts-expect-error — ws is compatible but not identical to the browser WebSocket type
globalThis.WebSocket = WebSocket;
