// @ts-check
// Parses conversations off the main thread. Message: {id, text, source} → {id, model} | {id, error}
import { parseConversation } from './parse.js';

self.onmessage = ({ data: { id, text, source } }) => {
  try {
    const t = performance.now();
    const model = parseConversation(text, source);
    self.postMessage({ id, model, ms: performance.now() - t });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
