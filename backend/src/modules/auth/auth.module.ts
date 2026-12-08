import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { RateGuard } from "../../common/guards/rate.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { ScopeGuard } from "../../common/guards/scope.guard.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { LoginLockout } from "./login-lockout.service.js";
import { SessionCookie } from "./session-cookie.js";

/** Sign-in, sessions and the four global guards, which run in the order listed (KEHOACH 10.14). */
@Module({
  imports: [JwtModule.register({ global: true })],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginLockout,
    SessionCookie,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RateGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ScopeGuard },
  ],
  exports: [AuthService, SessionCookie],
})
export class AuthModule {}
