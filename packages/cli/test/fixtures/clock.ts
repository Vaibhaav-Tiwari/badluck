import ledger from "./ledger.ts";

console.log("a message from user code");
export default { ...ledger, nodes: { db: () => void Date.now() } };
