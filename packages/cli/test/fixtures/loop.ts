import ledger from "./ledger.ts";

export default {
  ...ledger,
  nodes: {
    db: () => {
      for (;;);
    },
  },
};
