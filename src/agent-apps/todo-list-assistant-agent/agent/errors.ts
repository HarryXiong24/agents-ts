/** Mark explicit input/data validation separately from unexpected program errors. */

/** A known invalid value that a user or model can correct. */
export class InputValueError extends Error {
  override name = "InputValueError";
}

/** A known invalid input type; still a TypeError for direct callers. */
export class InputTypeError extends TypeError {
  override name = "InputTypeError";
}
