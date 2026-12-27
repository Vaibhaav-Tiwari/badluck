import { BadluckError } from "./errors.ts";
import { copyJson } from "./json.ts";
import type { AnyScenario, Fault, Plan } from "./types.ts";

const NAME = /^[\w.-]+$/;

/** Simulated ms at which a run ends. */
export function endOf(scenario: AnyScenario): number {
  return scenario.duration + (scenario.settle ?? (hasEventually(scenario) ? scenario.duration : 0));
}

function hasEventually(scenario: AnyScenario): boolean {
  return Object.keys(scenario.eventually ?? {}).length > 0;
}

export function validateScenario(scenario: AnyScenario): void {
  const need = (ok: boolean, message: string) => {
    if (!ok) throw new BadluckError("invalid-scenario", `scenario "${scenario.name}": ${message}`);
  };
  for (const node of Object.keys(scenario.nodes)) {
    need(NAME.test(node), `node name "${node}" may only use letters, digits, "_", "-" and "."`);
  }
  need(isTime(scenario.duration) && scenario.duration > 0, "duration must be a positive number");
  need(isTime(scenario.settle ?? 0), "settle must be a non-negative number");
  const { base, jitter, loss = 0, duplicate = 0 } = scenario.network ?? { base: 0, jitter: 0 };
  need(isTime(base) && isTime(jitter), "network.base and network.jitter must not be negative");
  need(isProbability(loss), "network.loss must be between 0 and 1");
  need(isProbability(duplicate), "network.duplicate must be between 0 and 1");
  const { op, sync } = scenario.disk ?? { op: 0, sync: 0 };
  need(isTime(op) && isTime(sync), "disk.op and disk.sync must not be negative");
}

/** Checks a plan, which may come from a file or a link, and returns a private copy of it. */
export function validatePlan(scenario: AnyScenario, input: Plan): Plan {
  let plan: Plan;
  try {
    plan = copyJson(input, "plan") as unknown as Plan;
  } catch (error) {
    throw new BadluckError("invalid-plan", (error as Error).message);
  }
  const need = (ok: boolean, message: string) => {
    if (!ok) throw new BadluckError("invalid-plan", `invalid plan: ${message}`);
  };
  need(isObject(plan), "not an object");
  need(plan.version === 1, `unsupported version ${plan.version}`);
  need(Number.isSafeInteger(plan.seed), "seed must be an integer");
  need(plan.jitter === "seeded" || plan.jitter === "calm", 'jitter must be "seeded" or "calm"');
  need(Array.isArray(plan.ops) && Array.isArray(plan.faults), "ops and faults must be arrays");

  const end = endOf(scenario);
  const opIds = new Set<string>();
  for (const op of plan.ops) {
    need(isObject(op) && typeof op.id === "string" && NAME.test(op.id), "op without a proper id");
    const where = `op "${op.id}"`;
    need(!opIds.has(op.id), `${where} appears twice`);
    opIds.add(op.id);
    need(typeof op.client === "string" && NAME.test(op.client), `${where} needs a client name`);
    need(!Object.hasOwn(scenario.nodes, op.client), `${where}: client "${op.client}" is a node`);
    need(isTime(op.at) && op.at <= end, `${where}: "at" must be between 0 and ${end}`);
    need(op.input !== undefined, `${where} has no input`);
  }

  const faultIds = new Set<string>();
  for (const fault of plan.faults) {
    need(isObject(fault) && typeof fault.id === "string", "fault without an id");
    const where = `fault "${fault.id}"`;
    need(!faultIds.has(fault.id), `${where} appears twice`);
    faultIds.add(fault.id);
    checkFault(scenario, fault, (ok, message) => need(ok, `${where}: ${message}`));
  }
  return plan;
}

function checkFault(
  scenario: AnyScenario,
  fault: Fault,
  need: (ok: boolean, message: string) => void,
): void {
  if ("at" in fault) need(isTime(fault.at), '"at" must be a non-negative number');
  if ("node" in fault) {
    need(Object.hasOwn(scenario.nodes, fault.node), `there is no node "${fault.node}"`);
  }
  if ("duration" in fault) need(isTime(fault.duration), '"duration" must be a non-negative number');
  switch (fault.kind) {
    case "crash":
      need(fault.at !== undefined && fault.node !== undefined, '"node" and "at" are required');
      need(
        fault.restartAfter === null || isTime(fault.restartAfter),
        '"restartAfter" must be null or a non-negative number',
      );
      need(["keep", "lose-unsynced", "torn"].includes(fault.disk), '"disk" is not a known mode');
      break;
    case "pause":
      need(isTime(fault.at) && isTime(fault.duration), '"at" and "duration" are required');
      need(fault.node !== undefined, '"node" is required');
      break;
    case "partition": {
      need(isTime(fault.at) && isTime(fault.duration), '"at" and "duration" are required');
      const { groups, oneWay } = fault;
      need((groups === undefined) !== (oneWay === undefined), 'give either "groups" or "oneWay"');
      if (groups !== undefined) {
        need(Array.isArray(groups) && groups.every(isNames), '"groups" must be lists of names');
      } else {
        need(isNames(oneWay?.from) && isNames(oneWay?.to), '"oneWay" needs "from" and "to" lists');
      }
      break;
    }
    case "clock":
      need(fault.at !== undefined && fault.node !== undefined, '"node" and "at" are required');
      need(Number.isFinite(fault.jump), '"jump" must be a number');
      need(
        fault.drift === undefined || (Number.isFinite(fault.drift) && fault.drift > -1),
        '"drift" must be greater than -1',
      );
      break;
    case "drop":
    case "delay":
    case "duplicate":
      need(typeof fault.message === "string", '"message" must be a message key');
      if (fault.kind === "delay") need(isTime(fault.by), '"by" must be a non-negative number');
      if (fault.kind === "duplicate") {
        need(fault.by === undefined || isTime(fault.by), '"by" must be a non-negative number');
      }
      break;
    default:
      need(false, `unknown kind "${(fault as { kind: unknown }).kind}"`);
  }
}

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isTime(value: unknown): boolean {
  // Beyond this, microseconds would no longer be exact.
  return typeof value === "number" && value >= 0 && value <= 1e12;
}
function isProbability(value: number): boolean {
  return value >= 0 && value <= 1;
}
function isNames(value: unknown): boolean {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}
