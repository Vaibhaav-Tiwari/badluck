import ledger from "./ledger.ts";

export const safe = { ...ledger, name: "safe", faults: {} };
export const unsafe = { ...ledger, name: "unsafe" };
export const notAScenario = { name: "something else" };
