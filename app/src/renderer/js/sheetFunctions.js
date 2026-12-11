/*
 * The worksheet functions Integra can work out, gathered into one table by name.
 *
 * How values are read (numbers, text, ranges, errors) is in sheetValues.js; the functions
 * themselves are grouped by kind in sheetFunctionsMath.js, sheetFunctionsText.js and
 * sheetFunctionsLookup.js.
 *
 * IF, IFS, IFERROR, IFNA, CHOOSE, SWITCH, AND and OR are worked out in sheetCalc.js instead: they
 * must not evaluate the branches they do not take.
 */

import { MATH } from './sheetFunctionsMath.js';
import { TEXT } from './sheetFunctionsText.js';
import { LOOKUP } from './sheetFunctionsLookup.js';

export { Err, E, isErr, Grid, num, text, bool, criterion } from './sheetValues.js';

export const FUNCTIONS = {
  ...MATH,
  ...TEXT,
  ...LOOKUP,
  // Older names Excel still accepts.
  STDEV: MATH['STDEV.S'],
  VAR: MATH['VAR.S'],
  'RANK.EQ': LOOKUP.RANK,
};

/** The worked-out-elsewhere ones (sheetCalc.js), named here so the editor can offer them. */
export const SPECIAL = ['IF', 'IFS', 'IFERROR', 'IFNA', 'CHOOSE', 'SWITCH', 'AND', 'OR'];
export const NAMES = [...Object.keys(FUNCTIONS), ...SPECIAL].sort();
