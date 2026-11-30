// Path: src/common/filters/database-exception.filter.ts
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

/**
 * Maps low-level PostgreSQL errors to proper HTTP responses instead of
 * leaking them as opaque 500s:
 *  - 23505 unique_violation      -> 409 (e.g. two simultaneous signups)
 *  - 23503 foreign_key_violation -> 409
 *  - 22P02 invalid_text_repr     -> 400 (bad enum / uuid value)
 *  - 23P01 exclusion_violation   -> 409 (double-booking, SDD 4.1)
 */
@Catch(QueryFailedError)
export class DatabaseExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DatabaseExceptionFilter.name);

  catch(exception: QueryFailedError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const code =
      (exception as any).driverError?.code ?? (exception as any).code;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';

    switch (code) {
      case '23505':
        status = HttpStatus.CONFLICT;
        message = 'A record with these unique values already exists';
        break;
      case '23503':
        status = HttpStatus.CONFLICT;
        message = 'The operation conflicts with a related record';
        break;
      case '23P01':
        status = HttpStatus.CONFLICT;
        message =
          'The requested dates are currently being booked by another guest';
        break;
      case '22P02':
      case '23514':
        status = HttpStatus.BAD_REQUEST;
        message = 'Invalid value supplied';
        break;
      default:
        this.logger.error(exception.message, exception.stack);
    }

    res
      .status(status)
      .json({ statusCode: status, message, error: HttpStatus[status] });
  }
}
