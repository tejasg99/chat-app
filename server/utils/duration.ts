const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

/**
 * Parses a duration like "15m", "7d", "1h" or "900" (seconds) into seconds.
 * Used for JWT_ACCESS_EXPIRES_IN and JWT_REFRESH_EXPIRES_IN so token lifetimes,
 * cookie maxAge and session expiry all come from one number.
 */
export const parseDurationSeconds = (value: string): number => {
  const match = /^\s*(\d+)\s*([smhdw]?)\s*$/i.exec(value);
  if (!match) throw new Error(`Invalid duration: "${value}" (use e.g. 15m, 7d, 3600)`);
  const amount = Number(match[1]);
  const unit = (match[2] || "s").toLowerCase();
  return amount * UNITS[unit];
};
