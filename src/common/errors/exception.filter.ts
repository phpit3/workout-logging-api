import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AppError, ErrorDetail } from './app-error';
import { ErrorCode } from './error-codes';

interface ErrorPayload {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details: ErrorDetail[];
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { id?: string }>();

    const { statusCode, code, message, details } =
      this.toErrorPayload(exception);

    response.status(statusCode).json({
      error: { code, message, details },
      requestId: request.id ?? 'unknown',
    });
  }

  private toErrorPayload(exception: unknown): ErrorPayload {
    if (exception instanceof AppError) {
      const { statusCode, code, message, details } = exception;
      return { statusCode, code, message, details };
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      return {
        statusCode,
        code:
          statusCode === HttpStatus.NOT_FOUND
            ? ErrorCode.NOT_FOUND
            : ErrorCode.VALIDATION_ERROR,
        message: exception.message,
        details: [],
      };
    }

    this.logger.error(
      'Unhandled exception',
      exception instanceof Error ? exception.stack : String(exception),
    );
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: 'An unexpected error occurred',
      details: [],
    };
  }
}
