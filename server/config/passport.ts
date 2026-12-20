import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { Strategy as JwtStrategy, ExtractJwt } from "passport-jwt";
import { env, features } from "./env.ts";
import { logger } from "../utils/logger.ts";
import { googleAuthService } from "../services/auth.service.ts";
import { isSessionActive } from "../services/session.service.ts";
import { findUserByGoogleId, findUserById } from "../repositories/auth.repository.ts";
import { JWT_ALGORITHM } from "../utils/token.ts";
import type { JwtAccessPayload } from "../types/index.ts";

// ─── JWT Strategy ─────────────────────────────────────────────────────────────
// Access tokens arrive only as a Bearer header (the web app keeps them in memory).
// The token's session must still be live, so logout takes effect immediately
// instead of when the token expires.
passport.use(
  new JwtStrategy(
    {
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: env.jwtAccessSecret,
      algorithms: [JWT_ALGORITHM],
    },
    async (payload: JwtAccessPayload, done) => {
      try {
        if (!payload.sid) return done(null, false);
        const [user, active] = await Promise.all([
          findUserById(payload.userId),
          isSessionActive(payload.sid, payload.userId),
        ]);
        if (!user || !active) return done(null, false);
        return done(null, user, { sid: payload.sid });
      } catch (error) {
        return done(error, false);
      }
    },
  ),
);

// ─── Google OAuth Strategy (optional) ─────────────────────────────────────────
// Registered only when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
// The verify step only resolves the user; the callback controller creates the session.
if (features.googleAuth) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: env.googleClientId,
        clientSecret: env.googleClientSecret,
        callbackURL: env.googleCallbackUrl,
        passReqToCallback: true,
      },
      async (req, _accessToken, _refreshToken, profile, done) => {
        try {
          // Confirming who's signed in (S31): only an already linked Google login
          // answers, and nothing is created or linked
          const state = typeof req.query.state === "string" ? req.query.state : "";
          if (state.split(".")[1] === "reauth") {
            const linked = await findUserByGoogleId(profile.id);
            return linked ? done(null, linked) : done(null, false);
          }

          const primary = profile.emails?.[0];
          if (!primary?.value) return done(new Error("No email from Google"), false);

          const verifiedFlag =
            (primary as { verified?: unknown }).verified ?? profile._json?.email_verified;

          const user = await googleAuthService({
            googleId: profile.id,
            email: primary.value.toLowerCase(),
            emailVerified: String(verifiedFlag) === "true",
            name: profile.displayName,
            avatar: profile.photos?.[0]?.value,
          });

          return done(null, user);
        } catch (error) {
          return done(error as Error, false);
        }
      },
    ),
  );
} else {
  logger.info("Google OAuth disabled (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set)");
}

export default passport;
