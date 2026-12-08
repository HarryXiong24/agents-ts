/**
 * Mark known input errors and storage failures apart from unexpected errors.
 *
 * The tool wrapper in tools/index.ts turns an InputError into a failed tool
 * result the model can correct, and a StorageError into a stop of the turn
 * and the chat. Any other error is a bug: it continues to Claude Code as is.
 */

/** A known invalid value that the user or the model can correct. */
export class InputError extends Error {
  override name = "InputError";
}

/** A database cannot be opened, read or written. */
export class StorageError extends Error {
  override name = "StorageError";
}
