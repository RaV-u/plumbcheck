import { createContractValidator } from './contract.js';
import { isDeepStrictEqual } from 'node:util';

export const same = isDeepStrictEqual;
export const own = (object, key) => Object.hasOwn(object, key);
export const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const validateSuite = createContractValidator();

/** Contracts whose cases have no `calls` are agent-mode; everything else is planned. */
export const contractMode = contract => Array.isArray(contract?.cases) && contract.cases.every(c => c && typeof c === 'object' && !Object.hasOwn(c, 'calls')) ? 'agent' : 'planned';

/** Contract problems as data ({ valid, mode, errors: [{ path, message }] }), so an assistant can fix all of them in one pass. */
export function checkContract(contract, mode = contractMode(contract)) {
  const errors = validateSuite.errors(contract, { mode });
  return { valid: errors.length === 0, mode, errors };
}

/** Own-property-only dotted paths; the empty path selects the whole result. */
export function readPath(value, path) {
  if (path === '') return { found: true, value };
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object' || !own(value, part)) return { found: false };
    value = value[part];
  }
  return { found: true, value };
}
