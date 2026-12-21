import { ApiError } from '../../../lib/errors.js';

export class BoardRevisionError extends ApiError {
  constructor(message: string, code: string, readonly target: string, readonly revision: string) {
    super(409, message, undefined, code);
  }
}
