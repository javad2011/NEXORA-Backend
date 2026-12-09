export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function badRequest(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

export function unauthorized(code = 'unauthorized', message = 'Authentication required'): AppError {
  return new AppError(401, code, message);
}

export function forbidden(code = 'forbidden', message = 'Forbidden'): AppError {
  return new AppError(403, code, message);
}

export function notFound(message = 'Not found'): AppError {
  return new AppError(404, 'not_found', message);
}

export function conflict(code: string, message: string): AppError {
  return new AppError(409, code, message);
}
