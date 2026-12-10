export type SeqLoomErrorCode =
  | "INVALID_ARGUMENT"
  | "FORMAT_AMBIGUOUS"
  | "PARSE_ERROR"
  | "IDENTITY_MISMATCH"
  | "LIMIT_EXCEEDED"
  | "CAPABILITY_UNAVAILABLE"
  | "ACCESS_DENIED"
  | "CANCELLED";

export interface Diagnostic {
  readonly level: "info" | "warning" | "error";
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export class SeqLoomError extends Error {
  readonly code: SeqLoomErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: SeqLoomErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "SeqLoomError";
    this.code = code;
    this.details = details;
  }

  toJSON(): {
    code: SeqLoomErrorCode;
    message: string;
    details?: Readonly<Record<string, unknown>>;
  } {
    return this.details
      ? { code: this.code, message: this.message, details: this.details }
      : { code: this.code, message: this.message };
  }
}
