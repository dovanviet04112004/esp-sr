import {
  BadRequestException,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import type { Request, Response } from "express";

import type { ErrorBody } from "../dto/error-body.dto.js";

// The wording of Nest's own 404 for a path no controller serves; it is all that marks it.
const NO_ROUTE = /^Cannot [A-Z]+ \//;
// The wording Nest's ParseIntPipe and ParseUUIDPipe refuse with; it is all that marks them.
const ID_PIPE = /^Validation failed \((numeric string|uuid( v ?\d)?) is expected\)$/;

/** One shape for every error the api returns, so a client parses one thing (KEHOACH 4.10). */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger(AllExceptionsFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const known = error instanceof HttpException ? coded(error) : null;
    const statusCode = known ? known.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    // Nest serves its 404 from a router mounted under the prefix, where req.path has lost it.
    const path = req.originalUrl.split("?")[0] ?? req.path;

    // An unknown failure says nothing outward: its detail tends to name tables, files and versions.
    const message = known ? messageOf(known) : "INTERNAL_ERROR";
    if (!known) {
      this.log.error(`${req.method} ${path}: ${String(error)}`);
    }
    const fields = known ? fieldsOf(known) : undefined;
    const heard = known ? heardOf(known) : undefined;
    const body: ErrorBody = {
      statusCode,
      message,
      ...(fields ? { fields } : {}),
      ...(heard === undefined ? {} : { heard }),
      path,
      ts: new Date().toISOString(),
    };
    res.status(statusCode).json(body);
  }
}

// Nest words these two itself, so they get their codes here (CLAUDE.md 3.1).
function coded(error: HttpException): HttpException {
  const message = messageOf(error);
  if (error.getStatus() === HttpStatus.NOT_FOUND && NO_ROUTE.test(message)) {
    return new NotFoundException("ROUTE_NOT_FOUND");
  }
  if (error.getStatus() === HttpStatus.BAD_REQUEST && ID_PIPE.test(message)) {
    return new BadRequestException("ID_INVALID");
  }
  return error;
}

function messageOf(error: HttpException): string {
  const body = error.getResponse();
  if (typeof body === "string") {
    return body;
  }
  const held = (body as { message?: string | string[] }).message;
  if (Array.isArray(held)) {
    return held[0] ?? error.message;
  }
  return held ?? error.message;
}

function fieldsOf(error: HttpException): string[] | undefined {
  const body = error.getResponse();
  const held = typeof body === "object" && body !== null ? (body as { fields?: unknown }).fields : undefined;
  return Array.isArray(held) ? held.map(String) : undefined;
}

function heardOf(error: HttpException): string | undefined {
  const body = error.getResponse();
  const held = typeof body === "object" && body !== null ? (body as { heard?: unknown }).heard : undefined;
  return typeof held === "string" ? held : undefined;
}
