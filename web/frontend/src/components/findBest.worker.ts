import { findBest } from "./findBest";

// Runs the exhaustive search off the page's thread, so the page stays usable meanwhile
self.onmessage = (e: MessageEvent) => {
  const { items, patterns, minCount, goal } = e.data;
  self.postMessage(findBest(items, patterns, minCount, goal));
};
