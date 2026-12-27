/**
 * Clients send from addresses like `alice/op3` or, for the first `request` of that operation,
 * `alice/op3/1`. This returns the client's name, which is its lane in the trace. The address of a
 * node is just its name.
 */
export function laneOf(address: string): string {
  const slash = address.indexOf("/");
  return slash === -1 ? address : address.slice(0, slash);
}
