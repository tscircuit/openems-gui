type FieldErrorType =
  | "missing_physical_property"
  | "invalid_physical_property"
  | "unsupported_model"
  | "invalid_excitation"
  | "invalid_component_model"
  | "invalid_board"
  | "invalid_job"
  | "planner_failed"

export class FieldError extends Error {
  constructor(public readonly errorData: {
    error_type: FieldErrorType
    message: string
    property_path?: string
  }) {
    super(errorData.message)
    this.name = "FieldError"
  }
}

export function failField(error_type: FieldErrorType, message: string, property_path?: string): never {
  throw new FieldError({ error_type, message, property_path })
}
