import { applyDecorators, createParamDecorator, SetMetadata, UseGuards, type ExecutionContext } from "@nestjs/common";

import { PublisherGuard, type Published } from "../guards/publisher.guard.js";
import { Public } from "./public.decorator.js";

export const PUBLISHER_KEY = "publisher";

/** Open a route to the machines of RELEASE_PUBLISHERS and to nobody signed in; the reference's callers line reads it back. */
export const ForPublishers = (): MethodDecorator => applyDecorators(Public(), SetMetadata(PUBLISHER_KEY, true), UseGuards(PublisherGuard));

/** The machine whose token opened a route marked ForPublishers. */
export const CurrentPublisher = createParamDecorator((_data: unknown, context: ExecutionContext): string => {
  return context.switchToHttp().getRequest<Published>().publisher ?? "";
});
