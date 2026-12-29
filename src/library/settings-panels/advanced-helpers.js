/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { buildUserDifficultyMap } from "../../core/difficulty-map.js";

/** raw difficulty label → canonical, from the settings the Platforms panel writes. */
export function buildDifficultyOverrides(settings) {
  return buildUserDifficultyMap(settings || {});
}
