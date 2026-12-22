export class AppError extends Error {
  constructor(public code: string, message: string, public status = 400, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError("not_found", `${what} not found`, 404);
