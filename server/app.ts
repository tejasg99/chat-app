import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import passport from "./config/passport.ts";
import { env, features } from "./config/env.ts";
import { generalRateLimiter } from "./middlewares/rateLimiter.middleware.ts";
import { errorHandler, notFoundHandler } from "./middlewares/error.middleware.ts";
import router from "./routes/index.ts";
import { requireWebProxy } from "./middlewares/webProxy.middleware.ts";
import { requestContext } from "./middlewares/requestContext.middleware.ts";
import { checkHealth } from "./services/health.service.ts";

const app = express();

// Behind the Next.js /api rewrite (or a load balancer) req.ip must come from
// X-Forwarded-For, or every user would share the proxy's rate-limit bucket.
app.set("trust proxy", env.trustProxy);

// ─── Request id + structured request log ─────────────────────────────────────
app.use(requestContext);

// ─── Security Middleware ──────────────────────────────────────────────────────
app.use(helmet());

app.use(
  cors({
    // CLIENT_URL, MOBILE_ORIGINS, and LAN addresses in development (config/env.ts)
    origin: [...env.allowedOrigins],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Client-Type", "X-Request-Id"],
    exposedHeaders: ["X-Request-Id"],
  }),
);

// ─── Only through the web app ─────────────────────────────────────────────────
// After CORS, so preflights are answered; before any body is read
app.use("/api", requireWebProxy);

// ─── Body & Cookie Parsing ────────────────────────────────────────────────────
// JSON bodies are small (a message is at most 5000 characters); images go
// through multipart uploads, which have their own limit. No urlencoded parser:
// nothing here takes HTML form posts, and accepting them is what let another
// site sign a visitor into its own account (login CSRF, S29).
// The one larger case is a batch of encrypted message keys going to the backup (M15).
app.use("/api/crypto", express.json({ limit: "512kb" }));
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

// ─── Passport ─────────────────────────────────────────────────────────────────
app.use(passport.initialize());

// ─── Rate Limiting ────────────────────────────────────────────────────────────
app.use("/api", generalRateLimiter);

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use("/api", router);

// ─── Health Check ─────────────────────────────────────────────────────────────
// 200 when Mongo and Redis both answer, 503 otherwise, so a load balancer
// stops routing to a node that can't serve requests
app.get("/health", async (_req, res) => {
  const report = await checkHealth();
  res
    .status(report.status === "OK" ? 200 : 503)
    .json({ ...report, timestamp: new Date().toISOString(), features });
});

// ─── Error Handling ───────────────────────────────────────────────────────────
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
