// What runs in the sandboxed worker. Bundled into one classic script, see `vite.config.ts`.
import { execute } from "./jobs.ts";
import type { Job, Report } from "./protocol.ts";

declare const self: {
  importScripts(url: string): void;
  postMessage(data: string): void;
  onmessage: ((event: { data: { id: number; job: Job } }) => void) | null;
};

// Taken before any foreign code runs, which could otherwise put its own in their place by accident.
const { importScripts } = self;
const send = self.postMessage.bind(self);
const post = (report: Report) => send(JSON.stringify(report));
const now = performance.now.bind(performance);

/** Runs a module as a script of its own. That keeps `eval` forbidden and line numbers right. */
function evaluate(code: string, path: string) {
  const slot = self as unknown as Record<string, unknown>;
  const script = `self.__module=function(exports,require){"use strict";${code}\n}\n//# sourceURL=${path}`;
  // Firefox and Safari refuse scripts without a type.
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
  try {
    importScripts.call(self, url);
    return slot.__module as (exports: object, require: (from: string) => unknown) => void;
  } finally {
    URL.revokeObjectURL(url);
    delete slot.__module;
  }
}

let queue: Promise<void> = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => execute(data.id, data.job, evaluate, post, now));
};
post({ type: "ready" });
