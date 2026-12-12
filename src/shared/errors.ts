export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function badRequest(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

export function unauthorized(code = 'unauthorized', message = 'Authentication is required'): AppError {
  return new AppError(401, code, message);
}

export function forbidden(code = 'forbidden', message = 'You do not have access to this resource'): AppError {
  return new AppError(403, code, message);
}

export function notFound(message = 'Resource not found'): AppError {
  return new AppError(404, 'not_found', message);
}

export function conflict(code: string, message: string): AppError {
  return new AppError(409, code, message);
}
